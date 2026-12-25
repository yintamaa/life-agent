package node

import (
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"net/rpc"
	"os"
	"sync"
	"time"

	"github.com/yintamaa/life-agent/pkg/agent"
	"github.com/yintamaa/life-agent/pkg/nodeupdate"
)

// Only the resident node can start a worker. The private process protocol is
// distinct from Hub frames. Never dispatch a method name supplied by a Hub
// directly to the private RPC server.
const executionProtocol = 1

type ExecutorInit struct {
	Protocol int
	Local    bool
	Config   Config
	// These fields are deliberately absent from the public JSON representations.
	PairBase string
	Disabled [5]bool
	Grants   []map[string]string
}

func runtimes(c *Config) []*RuntimeConfig {
	return []*RuntimeConfig{&c.Claude, &c.Codex, &c.Agy, &c.T3, &c.Trae}
}
func initialConfig(cfg Config, local bool) ExecutorInit {
	p := ExecutorInit{Protocol: executionProtocol, Config: cfg, Local: local, PairBase: cfg.pairBase}
	for i, c := range runtimes(&cfg) {
		p.Disabled[i] = c.disabled
	}
	for _, w := range cfg.Workspaces {
		p.Grants = append(p.Grants, w.LocalTools)
	}
	return p
}

type ExecutorInfo struct {
	Protocol, PID int
	Version       string
	Info          Info
	Quotas        []agent.QuotaReading
}
type ExecutorResult struct{ Value json.RawMessage }
type ExecutorCall struct {
	Frame   Frame
	Started bool
	Token   string
}
type SlotRequest struct{ ID, Token string }
type returnPipe struct {
	*rpc.Client
	firstScan chan struct{}
	scanned   sync.Once
}

func (p *returnPipe) report(f Frame) error {
	if f.Type == "outside" {
		// The worker's local file map and writer locks are now populated.
		p.scanned.Do(func() { close(p.firstScan) })
	}
	return p.Call("Host.Report", f, &struct{}{})
}

type sharedSlot struct {
	pipe    *returnPipe
	started bool
	request SlotRequest
}

func (t *sharedSlot) Wait(ctx context.Context) error {
	call := t.pipe.Go("Host.Wait", t.request, &struct{}{}, make(chan *rpc.Call, 1))
	select {
	case <-ctx.Done():
		return ctx.Err()
	case r := <-call.Done:
		return r.Error
	}
}

// Release is coupled to committing the terminal event in the host outbox.
func (*sharedSlot) Release() {}

type executor struct {
	parent      *returnPipe
	ctx         context.Context
	client      *Client
	watchCancel context.CancelFunc
	watchDone   chan struct{}
	ready       sync.Once
}

func RunExecutor() error {
	return nodeupdate.Serve(func(back *rpc.Client) (any, func()) {
		ctx, cancel := context.WithCancel(context.Background())
		w := &executor{ctx: ctx, parent: &returnPipe{Client: back, firstScan: make(chan struct{})}}
		return w, func() {
			cancel()
			if w.client != nil {
				w.stopWatch()
				w.client.node.mu.Lock()
				for _, s := range w.client.node.sessions {
					if s.cancel != nil {
						s.cancel()
					}
				}
				w.client.node.mu.Unlock()
			}
		}
	})
}
func (w *executor) Init(p ExecutorInit, reply *ExecutorInfo) error {
	if p.Protocol != executionProtocol || len(p.Grants) != len(p.Config.Workspaces) {
		return errors.New("执行器协议不兼容")
	}
	var err error
	started := false
	w.ready.Do(func() { started = true; err = w.init(p, reply) })
	if !started {
		return errors.New("执行器已启动")
	}
	return err
}
func (p ExecutorInit) config() Config {
	p.Config.pairBase = p.PairBase
	for i, c := range runtimes(&p.Config) {
		c.disabled = p.Disabled[i]
	}
	for i := range p.Config.Workspaces {
		p.Config.Workspaces[i].LocalTools = p.Grants[i]
	}
	return p.Config
}

func (w *executor) init(p ExecutorInit, reply *ExecutorInfo) error {
	exe, err := os.Executable()
	if err != nil {
		return err
	}
	client := &Client{local: p.Local, parent: w.parent}
	n, err := New(p.config(), client, exe)
	if err != nil {
		return err
	}
	if p.Local {
		// Like NewLocalClient, load only this installation's approved
		// projects, never those of another attachment or a remote Hub.
		if err := n.loadWorkspaces(); err != nil {
			return err
		}
	}
	client.node = n
	serve, err := n.ListenHooks(w.ctx)
	if err != nil {
		return err
	}
	w.client = client
	go func() {
		if err := serve(); err != nil {
			slog.Error("执行器审批服务停止", "err", err)
		}
	}()
	return w.Describe(false, reply)
}
func (w *executor) Describe(readings bool, r *ExecutorInfo) error {
	r.PID, r.Protocol, r.Version = os.Getpid(), executionProtocol, nodeupdate.Version()
	r.Info = w.client.node.Info(w.ctx)
	if readings && w.client.local {
		r.Quotas = w.client.localReadings(w.ctx)
	}
	return nil
}
func (w *executor) Invoke(q ExecutorCall, reply *ExecutorResult) error {
	// A phone can reconnect immediately after a detach, before the next
	// scanner's first snapshot. Only outside operations need that snapshot.
	if outsideCall(q.Frame) && !w.client.node.cfg.Outside.Disabled {
		select {
		case <-w.parent.firstScan:
		case <-w.ctx.Done():
			return w.ctx.Err()
		case <-time.After(12 * time.Second):
			return errors.New("原会话列表还在加载，请刷新后重试")
		}
	}
	var ticket *sharedSlot
	if q.Frame.Method == "run_turn" {
		var r TurnReq
		if err := json.Unmarshal(q.Frame.Params, &r); err != nil {
			return err
		}
		ticket = &sharedSlot{pipe: w.parent, started: q.Started, request: SlotRequest{r.TaskID, q.Token}}
	}
	value, err := w.client.dispatch(w.ctx, q.Frame, ticket)
	if err != nil {
		return err
	}
	// The outer response needs an object even for methods with no result.
	data, err := json.Marshal(value)
	reply.Value = data
	return err
}
func (w *executor) Pause(_ bool, _ *struct{}) error {
	ctx, cancel := context.WithTimeout(w.ctx, 9*time.Second)
	defer cancel()
	return w.client.PauseLocal(ctx)
}
func (w *executor) stopWatch() {
	if w.watchCancel != nil {
		w.watchCancel()
		<-w.watchDone
		w.watchCancel = nil
	}
}
func (w *executor) Watch(on bool, _ *struct{}) error {
	if !on {
		w.stopWatch()
		return nil
	}
	if w.watchCancel != nil {
		return nil
	}
	ctx, cancel := context.WithCancel(w.ctx)
	w.watchCancel = cancel
	done := make(chan struct{})
	w.watchDone = done
	go func() { defer close(done); w.client.node.WatchOutside(ctx) }()
	return nil
}

type WindowState struct {
	Joined, Busy bool
}

// The caller serializes this check with admission of new RPCs. Active native
// prompts and unanswered questions must not be interrupted during a reload.
func (w *executor) Windows(_ bool, result *WindowState) error {
	n := w.client.node
	s := &n.outside
	s.mu.Lock()
	defer s.mu.Unlock()
	result.Joined = len(s.joined) > 0 || len(s.retries) > 0 || s.rejoining > 0
	result.Busy = s.rejoining > 0
	for _, j := range s.joined {
		j.mu.Lock()
		if len(j.pending) > 0 || j.agy != nil && j.native.Turn != "" {
			result.Busy = true
		}
		j.mu.Unlock()
	}
	return nil
}
