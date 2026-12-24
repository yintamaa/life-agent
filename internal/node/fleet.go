package node

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"net/rpc"
	"reflect"
	"sync"
	"sync/atomic"
	"time"

	"github.com/yintamaa/life-agent/pkg/agent"
	"github.com/yintamaa/life-agent/pkg/nodeupdate"
	"github.com/yintamaa/life-agent/pkg/scheduler"
)

// Fleet is resident for one paired attachment. The link, scheduler, and
// durable receipt stream are shared by all worker versions. Candidate checks
// run outside gate so they cannot stall commands on a serving worker.
type Fleet struct {
	client   *Client
	gate     sync.RWMutex
	current  *generation
	watching atomic.Pointer[generation]
	grants   atomic.Uint64
	draining []*generation
	closing  bool
	stop     chan struct{}
	done     chan struct{}

	jobsMu                 sync.Mutex
	jobs, approvals        map[string]*assignment
	acp                    map[string]*generation
	background, foreground *scheduler.Pool
}
type generation struct {
	fleet   *Fleet
	proc    *nodeupdate.Process
	image   *nodeupdate.Image
	cfg     Config
	version string
}

func (g *generation) exited() bool {
	select {
	case <-g.proc.Done():
		return true
	default:
		return false
	}
}
func (g *generation) windows() (WindowState, error) {
	var state WindowState
	if g.exited() {
		return state, nil
	}
	err := g.proc.Call("Worker.Windows", true, &state)
	return state, err
}

// LiveConfig checks the allowlist against the original attachment. Identity,
// credentials, grants and workspaces cannot change as a side effect of reload.
func LiveConfig(initial, next Config) error {
	if next.MaxConcurrent < 0 {
		return errors.New("max_concurrent 不能为负数")
	}
	if next.Approval.Timeout < 0 {
		return errors.New("审批等待时长不能为负数")
	}
	initial.MaxConcurrent = next.MaxConcurrent
	initial.Approval.Timeout = next.Approval.Timeout
	initial.Outside.Disabled = next.Outside.Disabled
	initial.Outside.Control = next.Outside.Control
	initial.Outside.LiveOnly = next.Outside.LiveOnly
	values := runtimes(&next)
	for i, v := range runtimes(&initial) {
		v.Path, v.Model = values[i].Path, values[i].Model
	}
	if !reflect.DeepEqual(initial, next) {
		return errors.New("节点身份、工作区、授权或其他启动设置有变化，请恢复后重试或空闲时完整重启")
	}
	return nil
}

func (f *Fleet) candidate(image *nodeupdate.Image, cfg Config) (*generation, Info, error) {
	g := &generation{fleet: f, image: image, cfg: cfg}
	var err error
	g.proc, err = nodeupdate.Start(image, g)
	if err != nil {
		return nil, Info{}, fmt.Errorf("无法启动候选执行器: %w", err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	var ready ExecutorInfo
	if err := g.proc.Check(ctx, initialConfig(cfg, f.client.local), &ready); err != nil {
		g.proc.Stop()
		return nil, Info{}, fmt.Errorf("候选执行器预检失败: %w", err)
	}
	if ready.Protocol != executionProtocol || ready.PID != g.proc.PID || ready.Version == "" || ready.Info.Name != f.client.node.Name() || g.exited() {
		g.proc.Stop()
		return nil, Info{}, errors.New("候选执行器版本、身份或协议不匹配")
	}
	g.version = ready.Version
	return g, ready.Info, nil
}

// PrepareFleet is called before publishing the link. No outside scanner
// starts until the Hub selection is committed and Activate is called.
func (c *Client) PrepareFleet(image *nodeupdate.Image, cfg Config) (*Fleet, error) {
	if cfg.MaxConcurrent < 0 {
		return nil, errors.New("max_concurrent 不能为负数")
	}
	f := &Fleet{client: c, stop: make(chan struct{}), done: make(chan struct{}),
		jobs: make(map[string]*assignment), approvals: make(map[string]*assignment), acp: make(map[string]*generation),
		background: scheduler.NewPool(cfg.MaxConcurrent), foreground: scheduler.NewPool(1)}
	g, _, err := f.candidate(image, cfg)
	if err != nil {
		return nil, err
	}
	f.current = g
	c.gate.Lock()
	c.retired = false
	c.fleet = f
	c.gate.Unlock()
	c.mu.Lock()
	c.outside, c.hasOut = nil, false
	c.mu.Unlock()
	go f.maintain()
	return f, nil
}

func (f *Fleet) Activate() error {
	f.gate.Lock()
	defer f.gate.Unlock()
	return f.moveScanner(f.current)
}

func (f *Fleet) moveScanner(next *generation) error {
	old := f.watching.Load()
	if old == next {
		return nil
	}
	if old != nil && !old.exited() {
		if err := old.proc.Call("Worker.Watch", false, &struct{}{}); err != nil {
			return err
		}
	}
	f.watching.Store(next)
	if old != nil && (next.cfg.Outside.Disabled || next.cfg.Outside.LiveOnly != old.cfg.Outside.LiveOnly || !next.cfg.Outside.Control && old.cfg.Outside.Control) {
		_ = f.client.OutsideSessions(context.Background(), "", nil)
	}
	if err := next.proc.Call("Worker.Watch", true, &struct{}{}); err != nil {
		f.watching.Store(old)
		if old != nil {
			_ = old.proc.Call("Worker.Watch", true, &struct{}{})
		}
		return err
	}
	return nil
}

func (f *Fleet) Apply(image *nodeupdate.Image, cfg Config) error {
	f.gate.RLock()
	old := f.current
	revision := f.grants.Load()
	watcher := f.watching.Load()
	f.gate.RUnlock()
	if err := LiveConfig(old.cfg, cfg); err != nil {
		return err
	}
	if image == old.image && reflect.DeepEqual(old.cfg, cfg) && !old.exited() {
		return nil
	}
	// Avoid probing all tools again while waiting on a native prompt.
	if watcher != nil && !reflect.DeepEqual(watcher.cfg.Outside, cfg.Outside) {
		state, err := watcher.windows()
		if err != nil {
			return err
		}
		if err := canMoveWindows(watcher, cfg, state); err != nil {
			return err
		}
	}
	next, info, err := f.candidate(image, cfg)
	if err != nil {
		return err
	}
	published := false
	defer func() {
		if !published {
			next.proc.Stop()
		}
	}()
	// A missing replacement binary for an enabled tool must not displace the
	// previous working one. Unrelated, already-offline tools do not block reload.
	for _, rt := range info.Runtimes {
		if rt.Error != "" && old.cfg.runtimePath(rt.Name) != cfg.runtimePath(rt.Name) {
			return fmt.Errorf("%s 新工具未通过检查，请核对路径和登录状态", rt.Name)
		}
	}
	for _, tool := range info.Tools {
		if (tool.State == "missing" || tool.State == "wrong_cli") && old.cfg.runtimePath(tool.Name) != cfg.runtimePath(tool.Name) {
			return fmt.Errorf("%s 新工具路径不可用，请重新检查", tool.Name)
		}
	}
	f.gate.Lock()
	defer f.gate.Unlock()
	if f.closing || f.current != old || next.exited() {
		return errors.New("节点状态有变化，请重试")
	}
	if revision != f.grants.Load() {
		return fmt.Errorf("预检期间工作区或工具授权发生变化，请核对后再更新程序。%w", nodeupdate.ErrInUse)
	}
	watcher = f.watching.Load()
	if watcher == nil {
		return errors.New("节点尚未连接")
	}
	state, err := watcher.windows()
	if err != nil {
		return err
	}
	if err := canMoveWindows(watcher, cfg, state); err != nil {
		return err
	}
	// Preserve live original-window leases on a code change. The scanner moves
	// after the last disconnect. Explicit policy changes retire idle leases.
	if !reflect.DeepEqual(watcher.cfg.Outside, cfg.Outside) || !state.Joined {
		if err := f.moveScanner(next); err != nil {
			return fmt.Errorf("无法交接原会话: %w", err)
		}
	}
	f.current = next
	f.draining = append(f.draining, old)
	published = true
	if cfg.Outside.Disabled || cfg.Outside.LiveOnly && !old.cfg.Outside.LiveOnly {
		f.revokeForks()
	}
	f.background.Resize(cfg.MaxConcurrent)
	f.client.publishInfo(info)
	slog.Info("执行器已更新，新任务使用新版本", "pid", next.proc.PID, "version", next.version, "max_concurrent", cfg.MaxConcurrent, "outside", !cfg.Outside.Disabled, "control", cfg.Outside.Control && !cfg.Outside.Disabled)
	return nil
}

func canMoveWindows(watcher *generation, cfg Config, state WindowState) error {
	if !state.Joined && !state.Busy || reflect.DeepEqual(watcher.cfg.Outside, cfg.Outside) {
		return nil
	}
	if state.Busy {
		return fmt.Errorf("请先处理原窗口待确认请求或等待 ACP 操作结束。%w", nodeupdate.ErrInUse)
	}
	// A change to history alone must never revoke a live connection.
	if cfg.Outside.Control && !cfg.Outside.Disabled {
		return fmt.Errorf("原窗口仍已连接，断开后更新历史范围。%w", nodeupdate.ErrInUse)
	}
	return nil
}

func (c Config) runtimePath(name string) string {
	n := Node{cfg: c}
	return n.runtimeConfig(name).Path
}

func (f *Fleet) describe(readings bool) (ExecutorInfo, error) {
	f.gate.RLock()
	defer f.gate.RUnlock()
	var info ExecutorInfo
	err := f.current.proc.Call("Worker.Describe", readings, &info)
	return info, err
}

func (c *Client) describe(ctx context.Context) (Info, []agent.QuotaReading, error) {
	if c.fleet != nil {
		reply, err := c.fleet.describe(c.local)
		return reply.Info, reply.Quotas, err
	}
	info := c.node.Info(ctx)
	if c.local {
		return info, c.localReadings(ctx), nil
	}
	return info, nil, nil
}

func (c *Client) publishInfo(info Info) {
	c.mu.Lock()
	c.infoRevision++
	defer c.mu.Unlock()
	if c.conn != nil {
		if err := c.conn.send(Frame{Type: "info", Info: &info}); err != nil {
			_ = c.conn.Close()
		}
	}
}

func (f *Fleet) Status() nodeupdate.Status {
	f.gate.RLock()
	defer f.gate.RUnlock()
	f.jobsMu.Lock()
	defer f.jobsMu.Unlock()
	stats := func(g *generation) nodeupdate.WorkerStatus {
		st := nodeupdate.WorkerStatus{PID: g.proc.PID, Version: g.version, SHA256: g.image.Digest, Watching: f.watching.Load() == g}
		for _, j := range f.jobs {
			if j.worker == g {
				st.Tasks++
			}
		}
		return st
	}
	cfg := f.current.cfg
	s := nodeupdate.Status{
		Current: stats(f.current), MaxConcurrent: cfg.MaxConcurrent,
		ApprovalTimeout: cfg.Approval.WithDefaults().Timeout.String(),
		Discovery:       !cfg.Outside.Disabled, Control: cfg.Outside.Control && !cfg.Outside.Disabled,
		History: !cfg.Outside.LiveOnly && !cfg.Outside.Disabled,
	}
	for _, g := range f.draining {
		s.Draining = append(s.Draining, stats(g))
	}
	if f.current.exited() {
		s.Error = "当前执行器已退出，请回退或重新加载"
	}
	return s
}
func (f *Fleet) Info() (Info, error) { info, err := f.describe(false); return info.Info, err }

func (f *Fleet) guard(commit func() error) error {
	f.gate.Lock()
	defer f.gate.Unlock()
	state, err := f.watching.Load().windows()
	if err != nil {
		return err
	}
	if state.Joined || state.Busy || len(f.inventory()) > 0 {
		return errors.New("请等待任务和审批结束，断开已接管的会话后再切换")
	}
	return commit()
}

func (f *Fleet) pause(ctx context.Context) error {
	f.gate.Lock()
	defer f.gate.Unlock()
	f.closing = true
	var wait []*rpc.Call
	for _, g := range append(f.draining, f.current) {
		if !g.exited() {
			wait = append(wait, g.proc.Go("Worker.Pause", true, &struct{}{}, nil))
		}
	}
	var result error
	for _, r := range wait {
		select {
		case <-ctx.Done():
			return ctx.Err()
		case call := <-r.Done:
			result = errors.Join(result, call.Error)
		}
	}
	return result
}

func (f *Fleet) maintain() {
	defer close(f.done)
	t := time.NewTicker(time.Second)
	defer t.Stop()
	for {
		select {
		case <-f.stop:
			return
		case <-t.C:
			f.collect()
		}
	}
}
func (f *Fleet) collect() {
	f.gate.Lock()
	if f.closing {
		f.gate.Unlock()
		return
	}
	f.retryReceipts()
	if f.current.exited() {
		f.lost(f.current)
	}
	watcher := f.watching.Load()
	if watcher != nil && watcher != f.current && !f.current.exited() {
		state, err := watcher.windows()
		if err == nil && !state.Joined {
			_ = f.moveScanner(f.current)
		}
	}
	live := f.draining[:0]
	var retire []*generation
	for _, g := range f.draining {
		if g.exited() {
			f.lost(g)
		}
		f.jobsMu.Lock()
		keep := f.watching.Load() == g
		for _, job := range f.jobs {
			if job.worker == g {
				keep = true
			}
		}
		f.jobsMu.Unlock()
		if keep {
			live = append(live, g)
		} else {
			retire = append(retire, g)
		}
	}
	clear(f.draining[len(live):])
	f.draining = live
	f.gate.Unlock()
	// Stopping an idle process can take seconds. New turns, cancellations,
	// approvals and native input remain available throughout that wait.
	for _, g := range retire {
		g.proc.Stop()
	}
}

func (f *Fleet) Close() {
	close(f.stop)
	<-f.done
	f.gate.Lock()
	defer f.gate.Unlock()
	f.closing = true
	for _, g := range append(f.draining, f.current) {
		g.proc.Stop()
	}
}
