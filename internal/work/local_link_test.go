package work

import (
	"context"
	"errors"
	"net"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/gorilla/websocket"
	"github.com/yintamaa/life-agent/internal/node"
	"github.com/yintamaa/life-agent/internal/store"
	"github.com/yintamaa/life-agent/internal/triage"
	"github.com/yintamaa/life-agent/pkg/agent"
)

type liveLocalRuntime struct {
	started     chan agent.Spec
	input       chan string
	ask, finish chan struct{}
}

func (*liveLocalRuntime) Name() string                           { return "codex" }
func (*liveLocalRuntime) Detect(context.Context) (string, error) { return "local-test", nil }
func (r *liveLocalRuntime) Run(ctx context.Context, s agent.Spec, emit func(agent.Event)) error {
	r.started <- s
	if s.SessionID == "" {
		emit(agent.Event{Type: agent.EvSession, SessionID: "native-" + s.TaskID})
	}
	if strings.Contains(s.Prompt, "first-turn") {
		if s.PublishInput == nil || s.Approve == nil {
			return errors.New("missing native controls")
		}
		s.PublishInput(func(_ context.Context, text string) error { r.input <- text; return nil })
		defer s.PublishInput(nil)
		select {
		case <-r.ask:
		case <-ctx.Done():
			return ctx.Err()
		}
		if s.Approve(ctx, "exercise", "no external action", "test") {
			return errors.New("denied request was allowed")
		}
		emit(agent.Event{Type: agent.EvText, Text: "after-denial"})
		select {
		case <-r.finish:
		case <-ctx.Done():
			return ctx.Err()
		}
	}
	emit(agent.Event{Type: agent.EvResult, Text: "finished"})
	return nil
}

// Close the Hub and reopen its database without disturbing the executor.
// The tests use the same private protocol as the two production processes.
type localRig struct {
	t    *testing.T
	dir  string
	n    *node.Node
	c    *node.Client
	m    *Manager
	stop func()
}

func newLocalRig(t *testing.T, rt agent.Runtime) *localRig {
	t.Helper()
	dir := t.TempDir()
	n, err := node.New(node.Config{Name: "desktop", DataDir: dir, MaxConcurrent: 1,
		Workspaces: []node.Workspace{{Name: "repo", Path: dir}}}, nil, "")
	if err != nil {
		t.Fatal(err)
	}
	n.RegisterRuntime(rt)
	client, err := node.NewLocalClient(n, filepath.Join(dir, "outbox"), func(context.Context) (net.Conn, error) { return nil, errors.New("disconnected") })
	if err != nil {
		t.Fatal(err)
	}
	r := &localRig{t: t, dir: dir, n: n, c: client}
	t.Cleanup(func() { r.close(); client.Close() })
	r.open()
	return r
}
func (r *localRig) close() {
	if r.stop != nil {
		r.stop()
		r.stop = nil
	}
}
func (r *localRig) open() {
	t := r.t
	t.Helper()
	ctx, cancel := context.WithCancel(t.Context())
	tri, _ := triage.New(triage.Config{})
	db, err := store.Open(filepath.Join(r.dir, "hub.db"), tri)
	if err != nil {
		cancel()
		t.Fatal(err)
	}
	m := New(db)
	if err := m.RestorePendingInputs(ctx); err != nil {
		cancel()
		t.Fatal(err)
	}
	r.m = m
	ready := m.ReserveLocal("desktop")
	var handlers sync.WaitGroup
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
		handlers.Add(1)
		defer handlers.Done()
		m.ServeLocalNode(w, req)
	}))
	r.c.Tunnel = func(ctx context.Context) (net.Conn, error) {
		return (&net.Dialer{}).DialContext(ctx, "tcp", server.Listener.Addr().String())
	}
	end := make(chan struct{})
	go func() { defer close(end); r.c.Run(ctx) }()
	r.stop = func() {
		cancel()
		<-end
		server.Close()
		handlers.Wait()
		m.Wait()
		db.Close()
	}
	select {
	case <-ready:
	case <-time.After(8 * time.Second):
		t.Fatal("recovery timeout")
	}
}

func TestLocalLinkUpgrade(t *testing.T) {
	ctx := t.Context()
	live := &liveLocalRuntime{make(chan agent.Spec, 8), make(chan string, 2), make(chan struct{}), make(chan struct{})}
	r := newLocalRig(t, live)
	create := func(prompt string) store.Task {
		task, err := r.m.Create(ctx, CreateReq{Node: "desktop", Workspace: "repo", Runtime: "codex", Instruction: prompt})
		if err != nil {
			t.Fatal(err)
		}
		return task
	}
	task := create("first-turn")
	id := task.ID
	waitFor(t, "session and input", func() bool {
		task, _ = r.m.store.GetTask(ctx, id)
		return task.SessionID != "" && r.m.InputTicket(task) != ""
	})
	ticket := r.m.InputTicket(task)
	if err := r.m.TaskAction(ctx, id, TaskAction{Mode: "queue", TurnAt: task.TurnAt, Text: "after-first"}); err != nil {
		t.Fatal(err)
	}
	queued := create("queued-task")
	waitStatus(t, r.m.store, queued.ID, store.TaskQueued)
	r.close()
	r.open()
	if !r.m.Nodes(ctx)[0].Local || r.m.InputTicket(task) != ticket || r.m.TaskControls(ctx, task).Pending == nil {
		t.Fatal("lost live state")
	}
	if err := r.m.TaskAction(ctx, id, TaskAction{Mode: "steer", Ticket: ticket, Text: "same turn"}); err != nil {
		t.Fatal(err)
	}
	if got := <-live.input; got != "same turn" {
		t.Fatal(got)
	}
	r.close()
	close(live.ask)
	// Approval generated with no Hub attached must arrive on reconnect.
	r.open()
	waitStatus(t, r.m.store, id, store.TaskWaiting)
	pending, err := r.m.store.ListApprovals(ctx, id, true)
	if err != nil || len(pending) != 1 {
		t.Fatal(pending, err)
	}
	offline := New(r.m.store)
	if a, err := offline.Decide(ctx, pending[0].ID, true, "offline"); err == nil || a.Status != "pending" {
		t.Fatalf("consumed disconnected approval: %v %v", a, err)
	}
	r.close()
	r.open()
	a, err := r.m.Decide(ctx, pending[0].ID, false, "test")
	if err != nil || a.Status != "denied" {
		t.Fatal(a, err)
	}
	if _, err := r.m.Decide(ctx, a.ID, true, "another"); !errors.Is(err, store.ErrAlreadyDecided) {
		t.Fatal("second decision accepted", err)
	}
	r.close()
	close(live.finish)
	// Both turns finish while the Hub is gone. The unsent input should
	// arrive once, in the original thread, after the committed terminal.
	waitFor(t, "node ran queued task while offline", func() bool { return len(live.started) == 2 })
	r.open()
	waitFor(t, "delivered queued input", func() bool { return len(live.started) == 3 })
	waitStatus(t, r.m.store, id, store.TaskIdle)
	waitStatus(t, r.m.store, queued.ID, store.TaskIdle)
	r.close()
	r.open()
	first, second, third := <-live.started, <-live.started, <-live.started
	if first.TaskID != id || second.TaskID != queued.ID || third.SessionID != task.SessionID || third.TaskID != id || !strings.Contains(third.Prompt, "after-first") {
		t.Fatal("lost or repeated a turn")
	}
	if len(live.started) != 0 || r.m.TaskControls(ctx, task).Pending != nil || r.m.InputTicket(task) != "" {
		t.Fatal("repeated input or stale controls")
	}
	if _, err := r.m.ChangeTool(ctx, "desktop", "", "", "refresh", ""); err != nil {
		t.Fatal(err)
	}
}

func TestLocalNameReservedOnEveryRemoteRoute(t *testing.T) {
	rt := &pauseRuntime{started: make(chan agent.Spec, 1), name: "codex"}
	r := newLocalRig(t, rt)
	for _, paired := range []string{"", "desktop"} {
		server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, q *http.Request) { r.m.ServePairedNode(paired, w, q) }))
		c, _, err := websocket.DefaultDialer.Dial("ws"+strings.TrimPrefix(server.URL, "http"), nil)
		if err != nil {
			t.Fatal(err)
		}
		err = c.WriteJSON(node.Frame{Type: "hello", Node: "desktop", Recovery: true, Info: &node.Info{Name: "desktop"}})
		if err != nil {
			t.Fatal(err)
		}
		c.SetReadDeadline(time.Now().Add(3 * time.Second))
		_, _, err = c.ReadMessage()
		c.Close()
		server.Close()
		if !websocket.IsCloseError(err, 4003) {
			t.Fatalf("reserved name accepted: %v", err)
		}
	}
	if !r.m.Nodes(t.Context())[0].Local {
		t.Fatal("local link displaced")
	}
}

func TestLocalFullStopAfterUpgrade(t *testing.T) {
	rt := &pauseRuntime{started: make(chan agent.Spec, 4), name: "claude-code"}
	r := newLocalRig(t, rt)
	task, err := r.m.Create(t.Context(), CreateReq{Node: "desktop", Runtime: rt.Name(), Workspace: "repo", Instruction: "original"})
	if err != nil {
		t.Fatal(err)
	}
	waitFor(t, "session", func() bool { q, _ := r.m.store.GetTask(t.Context(), task.ID); return q.SessionID != "" })
	r.close()
	ctx, cancel := context.WithTimeout(t.Context(), 3*time.Second)
	defer cancel()
	if err := r.c.PauseLocal(ctx); err != nil {
		t.Fatal(err)
	}
	r.n.ResumeLocal()
	r.open()
	waitStatus(t, r.m.store, task.ID, store.TaskIdle)
	r.close()
	r.open()
	if len(rt.started) != 2 {
		t.Fatal("wrong number of turns", len(rt.started))
	}
	<-rt.started
	if s := <-rt.started; s.SessionID != "native-id" || s.Prompt != resumeInstruction {
		t.Fatal("replayed initial request")
	}
}

// An exit after claiming a queued input, but before recording the response,
// must not send a second prompt. It remains available for explicit withdrawal.
func TestLocalClaimedInputAfterUpgrade(t *testing.T) {
	rt := &pauseRuntime{started: make(chan agent.Spec, 4), name: "claude-code"}
	r := newLocalRig(t, rt)
	ctx := t.Context()
	task, err := r.m.Create(ctx, CreateReq{Node: "desktop", Runtime: rt.Name(), Workspace: "repo", Instruction: "original"})
	if err != nil {
		t.Fatal(err)
	}
	waitFor(t, "native thread", func() bool { task, _ = r.m.store.GetTask(ctx, task.ID); return task.SessionID != "" })
	p := &PendingInput{ID: "pending-1", Text: "check before retry", inherited: "high"}
	if err := r.m.claimInput(ctx, task.ID, p); err != nil {
		t.Fatal(err)
	}
	r.close()
	r.open()
	got := r.m.TaskControls(ctx, task).Pending
	if got == nil || got.ID != p.ID || got.inherited != p.inherited || got.Error == "" || got.Text != p.Text {
		t.Fatal(got)
	}
	if err := r.m.TaskAction(ctx, task.ID, TaskAction{Mode: "withdraw", Ticket: p.ID}); err != nil {
		t.Fatal(err)
	}
	if err := r.n.Cancel(task.ID); err != nil {
		t.Fatal(err)
	}
	waitStatus(t, r.m.store, task.ID, store.TaskCanceled)
	r.close()
	r.open()
	if got := r.m.TaskControls(ctx, task).Pending; got != nil || len(rt.started) != 1 {
		t.Fatal("duplicated stale input")
	}
}

func TestHubOnlyStepsBlockPlannedSwap(t *testing.T) {
	m := New(nil)
	m.delivery.active = map[string]context.CancelFunc{"verify": func() {}}
	ok := func() error { return nil }
	m.inputMu.Lock()
	if m.PrepareHubUpgrade(ok) == nil || m.updating {
		t.Fatal("interrupted an input dispatch")
	}
	m.inputMu.Unlock()
	m.automationMu.Lock()
	if m.PrepareHubUpgrade(ok) == nil || m.updating {
		t.Fatal("interrupted the scheduler")
	}
	m.automationMu.Unlock()
	if m.PrepareHubUpgrade(ok) == nil || m.updating {
		t.Fatal("interrupted delivery")
	}
	delete(m.delivery.active, "verify")
	m.packs.active = map[string]func(){"external": func() {}}
	if m.PrepareHubUpgrade(ok) == nil || m.updating {
		t.Fatal("interrupted plugin")
	}
	delete(m.packs.active, "external")
	if m.PrepareHubUpgrade(func() error { return errors.New("busy pairing") }) == nil || m.updating {
		t.Fatal("failed swap paused work")
	}
	if err := m.PrepareHubUpgrade(ok); err != nil || !m.updating {
		t.Fatal("idle swap rejected", err)
	}
	m.queueDelivery(t.Context(), store.WorkflowRun{ID: "late"})
	m.queuePack(t.Context(), store.WorkflowRun{ID: "late"})
}

func TestLocalInputAtHandover(t *testing.T) {
	ctx := t.Context()
	rt := &liveLocalRuntime{started: make(chan agent.Spec, 4)}
	r := newLocalRig(t, rt)
	task, err := r.m.Create(ctx, CreateReq{Node: "desktop", Workspace: "repo", Runtime: "codex", Instruction: "original"})
	if err != nil {
		t.Fatal(err)
	}
	waitStatus(t, r.m.store, task.ID, store.TaskIdle)
	// The terminal event is durable, but the dispatch has not acquired
	// inputMu when the old Hub agrees to stop.
	p := &PendingInput{ID: "scheduled", Text: "one follow-up"}
	if err := r.m.saveInput(ctx, task.ID, p); err != nil {
		t.Fatal(err)
	}
	r.m.pendingInputs.Store(task.ID, p)
	if err := r.m.PrepareHubUpgrade(func() error { return nil }); err != nil {
		t.Fatal(err)
	}
	r.m.finishInput(task.ID, p, node.StateIdle)
	r.close()
	if len(rt.started) != 1 {
		t.Fatal("old Hub started the next turn")
	}
	r.open()
	waitFor(t, "follow-up dispatched", func() bool { return len(rt.started) == 2 })
	waitStatus(t, r.m.store, task.ID, store.TaskIdle)
	r.close()
	r.open()
	if len(rt.started) != 2 || r.m.TaskControls(ctx, task).Pending != nil {
		t.Fatal("follow-up lost or duplicated")
	}
}
