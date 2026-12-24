package node

import (
	"bytes"
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/yintamaa/life-agent/pkg/agent"
)

func decisionOf(t *testing.T, out []byte) (string, string) {
	t.Helper()
	var v struct {
		H struct {
			Decision string `json:"permissionDecision"`
			Reason   string `json:"permissionDecisionReason"`
			Event    string `json:"hookEventName"`
		} `json:"hookSpecificOutput"`
	}
	if err := json.Unmarshal(out, &v); err != nil || v.H.Event != "PreToolUse" {
		t.Fatalf("bad hook output %q: %v", out, err)
	}
	return v.H.Decision, v.H.Reason
}

func TestHookSocketLifecycle(t *testing.T) {
	n, err := New(Config{Name: "hooks", DataDir: t.TempDir()}, nil, "moki")
	if err != nil {
		t.Fatal(err)
	}
	var previous string
	for range 2 {
		ctx, cancel := context.WithCancel(t.Context())
		serve, err := n.ListenHooks(ctx)
		if err != nil {
			cancel()
			t.Fatal(err)
		}
		path := n.sock
		done := make(chan error, 1)
		go func() { done <- serve() }()
		if path == previous || !privateSocket(path) {
			t.Errorf("expected a new private listener, got %q", path)
		}
		if _, err := n.ListenHooks(ctx); err == nil {
			t.Error("concurrent listener replaced the active one")
		}
		cancel()
		select {
		case err := <-done:
			if err != nil {
				t.Fatal(err)
			}
		case <-time.After(5 * time.Second):
			t.Fatal("hook listener did not stop")
		}
		if _, err := os.Lstat(filepath.Dir(path)); !os.IsNotExist(err) || n.sock != "" {
			t.Fatalf("listener not cleaned up: %q, %v", n.sock, err)
		}
		previous = path
	}
}

// Every failure path must deny (fail closed), with exit 0.
func TestHookFailsClosed(t *testing.T) {
	var out bytes.Buffer
	t.Setenv(EnvHookSock, "")
	if code := RunHook(strings.NewReader(`{"tool_name":"Bash"}`), &out, time.Second); code != 0 {
		t.Fatalf("exit %d", code)
	}
	if d, _ := decisionOf(t, out.Bytes()); d != "deny" {
		t.Fatalf("missing env must deny, got %s", d)
	}
	out.Reset()
	if code := RunHook(strings.NewReader(`not json`), &out, time.Second); code != 0 {
		t.Fatalf("exit %d", code)
	}
	if d, _ := decisionOf(t, out.Bytes()); d != "deny" {
		t.Fatal("bad input must deny")
	}
	out.Reset()
	t.Setenv(EnvHookSock, filepath.Join(t.TempDir(), "nope.sock"))
	t.Setenv(EnvTaskID, "t1234")
	_ = RunHook(strings.NewReader(`{"tool_name":"Bash","tool_input":{"command":"ls"}}`), &out, time.Second)
	if d, _ := decisionOf(t, out.Bytes()); d != "deny" {
		t.Fatal("unreachable node must deny")
	}
}

// fakeRuntime simulates a CLI that asks for two tool calls through the real hook.
type fakeRuntime struct{ tools []map[string]any }

func (f *fakeRuntime) Name() string                           { return "fake" }
func (f *fakeRuntime) Detect(context.Context) (string, error) { return "1.0", nil }
func (f *fakeRuntime) Run(ctx context.Context, spec agent.Spec, emit func(agent.Event)) error {
	for _, kv := range spec.Env {
		k, v, _ := strings.Cut(kv, "=")
		os.Setenv(k, v)
	}
	emit(agent.Event{Type: agent.EvSession, SessionID: "native-1"})
	for _, tool := range f.tools {
		in, _ := json.Marshal(tool)
		var out bytes.Buffer
		RunHook(bytes.NewReader(in), &out, 5*time.Second)
		var v struct {
			H struct {
				Decision string `json:"permissionDecision"`
			} `json:"hookSpecificOutput"`
		}
		_ = json.Unmarshal(out.Bytes(), &v)
		emit(agent.Event{Type: agent.EvToolResult, Text: v.H.Decision})
	}
	emit(agent.Event{Type: agent.EvResult, Text: "done"})
	return nil
}

type recHub struct {
	mu        sync.Mutex
	events    []agent.Event
	approvals chan ApprovalReq
}

func (h *recHub) SessionEvent(_ context.Context, _ string, ev agent.Event) error {
	h.mu.Lock()
	h.events = append(h.events, ev)
	h.mu.Unlock()
	return nil
}
func (h *recHub) ApprovalRequest(_ context.Context, r ApprovalReq) error {
	h.approvals <- r
	return nil
}

type permissionRuntime struct {
	name  string
	turns chan agent.Spec
}

func (runtime *permissionRuntime) Name() string { return runtime.name }
func (runtime *permissionRuntime) Detect(context.Context) (string, error) {
	return "test", nil
}
func (runtime *permissionRuntime) Run(ctx context.Context, spec agent.Spec, emit func(agent.Event)) error {
	runtime.turns <- spec
	return nil
}

func TestNativeTurnPermissions(t *testing.T) {
	for _, test := range []struct {
		name, runtime                                 string
		interactive, main, readOnly, rules, hook, ask bool
	}{
		{name: "codex ordinary", runtime: "codex", interactive: true, ask: true},
		{name: "codex main", runtime: "codex", main: true, ask: true},
		{name: "codex review", runtime: "codex", readOnly: true},
		{name: "claude ordinary", runtime: "claude-code", interactive: true, ask: true},
		{name: "claude main", runtime: "claude-code", main: true, ask: true},
		{name: "claude team", runtime: "claude-code", ask: true},
		{name: "claude review", runtime: "claude-code", readOnly: true, hook: true},
		{name: "claude explicit rules", runtime: "claude-code", rules: true, hook: true},
		{name: "agy", runtime: "agy"},
		{name: "t3", runtime: "t3"},
		{name: "trae", runtime: "traecli"},
	} {
		t.Run(test.name, func(t *testing.T) {
			dir := t.TempDir()
			hub := &recHub{approvals: make(chan ApprovalReq, 2)}
			config := Config{Name: "test", DataDir: dir, Workspaces: []Workspace{{Name: "ws", Path: dir}}, Approval: Policy{Timeout: 10 * time.Second}}
			if test.rules {
				config.Approval.AutoAllowTools = []string{}
			}
			node, err := New(config, hub, "/bin/true")
			if err != nil {
				t.Fatal(err)
			}
			runtime := &permissionRuntime{name: test.runtime, turns: make(chan agent.Spec, 1)}
			node.RegisterRuntime(runtime)
			ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
			defer cancel()
			request := TurnReq{TaskID: "task", Workspace: "ws", Runtime: test.runtime, Interactive: test.interactive, Main: test.main, ReadOnly: test.readOnly}
			if err := node.RunTurn(ctx, request); err != nil {
				t.Fatal(err)
			}
			var spec agent.Spec
			select {
			case spec = <-runtime.turns:
			case <-ctx.Done():
				t.Fatal(ctx.Err())
			}
			if (spec.HookCommand != "") != test.hook || (spec.Approve != nil) != test.ask || spec.ReadOnly != test.readOnly {
				t.Fatalf("hook=%t approve=%t readonly=%t", spec.HookCommand != "", spec.Approve != nil, spec.ReadOnly)
			}
			if test.ask {
				for _, allow := range []bool{true, false} {
					decision := make(chan bool, 1)
					go func() { decision <- spec.Approve(ctx, "Bash", "pwd", "confirm") }()
					select {
					case approval := <-hub.approvals:
						if approval.TaskID != request.TaskID || approval.Input != "pwd" || approval.Tool != "Bash" {
							t.Fatal(approval)
						}
						if err := node.Decide(approval.ID, allow, ""); err != nil || <-decision != allow {
							t.Fatal("wrong decision", err)
						}
						if node.Decide(approval.ID, !allow, "") != ErrUnknownApproval {
							t.Fatal("accepted replay")
						}
					case <-ctx.Done():
						t.Fatal(ctx.Err())
					}
				}
			}
		})
	}
}

func TestNativeApprovalTimeout(t *testing.T) {
	hub := &recHub{approvals: make(chan ApprovalReq, 1)}
	node, err := New(Config{DataDir: t.TempDir(), Approval: Policy{Timeout: 5 * time.Second}}, hub, "/bin/true")
	if err != nil {
		t.Fatal(err)
	}
	if decision, _ := node.askPermission(t.Context(), "task", "Bash", "pwd", ""); decision != Deny {
		t.Fatal(decision)
	}
	if node.Decide((<-hub.approvals).ID, true, "") != ErrUnknownApproval {
		t.Fatal("accepted expired approval")
	}
}

func TestRunTurnWithApproval(t *testing.T) {
	dir := t.TempDir()
	hub := &recHub{approvals: make(chan ApprovalReq, 4)}
	n, err := New(Config{Name: "test", DataDir: dir, Workspaces: []Workspace{{Name: "ws", Path: dir}},
		Approval: Policy{Timeout: 10 * time.Second}}, hub, "/bin/true")
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	serve, err := n.ListenHooks(ctx)
	if err != nil {
		t.Fatal(err)
	}
	go serve()
	n.RegisterRuntime(&fakeRuntime{tools: []map[string]any{
		{"tool_name": "Read", "tool_input": map[string]any{"file_path": "x"}},                  // auto-allowed
		{"tool_name": "Bash", "tool_input": map[string]any{"command": "git push origin main"}}, // needs a human
	}})
	if err := n.RunTurn(ctx, TurnReq{TaskID: "t-0001", Runtime: "fake", Workspace: "ws", Prompt: "hi"}); err != nil {
		t.Fatal(err)
	}
	if err := n.RunTurn(ctx, TurnReq{TaskID: "t-0001", Runtime: "fake", Workspace: "ws", Prompt: "again"}); err == nil {
		t.Fatal("second concurrent turn on the same task must be refused")
	}
	select {
	case ar := <-hub.approvals:
		if ar.Tool != "Bash" || ar.Input != "git push origin main" {
			t.Fatalf("approval %+v", ar)
		}
		if err := n.Decide(ar.ID, true, ""); err != nil {
			t.Fatal(err)
		}
		if err := n.Decide(ar.ID, false, ""); err != ErrUnknownApproval {
			t.Fatalf("second decision should be unknown, got %v", err)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("no approval request")
	}
	deadline := time.Now().Add(5 * time.Second)
	for time.Now().Before(deadline) {
		hub.mu.Lock()
		last := hub.events[len(hub.events)-1]
		hub.mu.Unlock()
		if last.Type == EvState && last.Text == StateIdle {
			break
		}
		time.Sleep(20 * time.Millisecond)
	}
	hub.mu.Lock()
	defer hub.mu.Unlock()
	var decisions []string
	for _, e := range hub.events {
		if e.Type == agent.EvToolResult {
			decisions = append(decisions, e.Text)
		}
	}
	if strings.Join(decisions, ",") != "allow,allow" {
		t.Fatalf("decisions %v (events %+v)", decisions, hub.events)
	}
	if hub.events[0].Type != EvState || hub.events[0].Text != StateRunning {
		t.Fatalf("first event should be running: %+v", hub.events[0])
	}
}

// blockRuntime runs until released (or cancelled), recording which tasks started.
type blockRuntime struct {
	mu      sync.Mutex
	started []string
	release map[string]chan struct{}
}

func (b *blockRuntime) Name() string                           { return "block" }
func (b *blockRuntime) Detect(context.Context) (string, error) { return "1.0", nil }
func (b *blockRuntime) Run(ctx context.Context, spec agent.Spec, emit func(agent.Event)) error {
	b.mu.Lock()
	b.started = append(b.started, spec.TaskID)
	ch := b.release[spec.TaskID]
	b.mu.Unlock()
	select {
	case <-ch:
		return nil
	case <-ctx.Done():
		return ctx.Err()
	}
}

func (b *blockRuntime) startedTasks() []string {
	b.mu.Lock()
	defer b.mu.Unlock()
	return append([]string(nil), b.started...)
}

func (h *recHub) states(task string) []string {
	h.mu.Lock()
	defer h.mu.Unlock()
	var out []string
	for _, e := range h.events {
		if e.Type == EvState {
			out = append(out, e.Text)
		}
	}
	return out
}

func waitFor(t *testing.T, what string, cond func() bool) {
	t.Helper()
	deadline := time.Now().Add(5 * time.Second)
	for !cond() {
		if time.Now().After(deadline) {
			t.Fatalf("timed out waiting for %s", what)
		}
		time.Sleep(10 * time.Millisecond)
	}
}

func TestMaxConcurrentQueuesTurns(t *testing.T) {
	dir := t.TempDir()
	hubs := map[string]*recHub{}
	var hubsMu sync.Mutex
	hub := hubFunc(func(task string, ev agent.Event) {
		hubsMu.Lock()
		h := hubs[task]
		if h == nil {
			h = &recHub{}
			hubs[task] = h
		}
		hubsMu.Unlock()
		_ = h.SessionEvent(context.Background(), task, ev)
	})
	stateOf := func(task string) []string {
		hubsMu.Lock()
		h := hubs[task]
		hubsMu.Unlock()
		if h == nil {
			return nil
		}
		return h.states(task)
	}
	n, err := New(Config{Name: "test", DataDir: dir, Workspaces: []Workspace{{Name: "ws", Path: dir}}, MaxConcurrent: 1}, hub, "/bin/true")
	if err != nil {
		t.Fatal(err)
	}
	if got := n.Info(context.Background()).MaxConcurrent; got != 1 {
		t.Fatalf("info max_concurrent = %d", got)
	}
	rt := &blockRuntime{release: map[string]chan struct{}{"t-0001": make(chan struct{}), "t-0002": make(chan struct{}), "t-0003": make(chan struct{})}}
	n.RegisterRuntime(rt)
	ctx := context.Background()
	for _, id := range []string{"t-0001", "t-0002", "t-0003"} {
		if err := n.RunTurn(ctx, TurnReq{TaskID: id, Runtime: "block", Workspace: "ws", Prompt: "hi"}); err != nil {
			t.Fatal(err)
		}
	}
	waitFor(t, "first turn to start", func() bool { return len(rt.startedTasks()) == 1 })
	time.Sleep(50 * time.Millisecond)
	if s := rt.startedTasks(); len(s) != 1 || s[0] != "t-0001" {
		t.Fatalf("only t-0001 may run, started %v", s)
	}
	if s := stateOf("t-0002"); len(s) != 0 {
		t.Fatalf("queued turn must not report running yet: %v", s)
	}
	// A queued turn can be cancelled without ever starting.
	if err := n.Cancel("t-0003"); err != nil {
		t.Fatal(err)
	}
	waitFor(t, "t-0003 cancelled", func() bool { s := stateOf("t-0003"); return len(s) == 1 && s[0] == StateCancelled })
	// Finishing the first frees the slot for the second.
	close(rt.release["t-0001"])
	waitFor(t, "t-0002 to start", func() bool { return len(rt.startedTasks()) == 2 })
	if s := rt.startedTasks(); s[1] != "t-0002" {
		t.Fatalf("started %v", s)
	}
	close(rt.release["t-0002"])
	waitFor(t, "t-0002 idle", func() bool { s := stateOf("t-0002"); return len(s) == 2 && s[1] == StateIdle })
	if s := stateOf("t-0002"); s[0] != StateRunning {
		t.Fatalf("t-0002 states %v", s)
	}
	if s := rt.startedTasks(); len(s) != 2 {
		t.Fatalf("cancelled turn must never start, started %v", s)
	}
}

type hubFunc func(task string, ev agent.Event)

func (f hubFunc) SessionEvent(_ context.Context, task string, ev agent.Event) error {
	f(task, ev)
	return nil
}
func (f hubFunc) ApprovalRequest(context.Context, ApprovalReq) error { return nil }

// Both pools enforce their own limit. A full pool must not borrow the
// other pool's slot or prevent that pool from executing.
func TestForegroundAndWorkerCapacity(t *testing.T) {
	dir := t.TempDir()
	n, err := New(Config{Name: "test", DataDir: dir, Workspaces: []Workspace{{Name: "ws", Path: dir}}, MaxConcurrent: 1}, hubFunc(func(string, agent.Event) {}), "/bin/true")
	if err != nil {
		t.Fatal(err)
	}
	rt := &blockRuntime{release: map[string]chan struct{}{}}
	ids := []string{"worker1", "worker2", "main1", "main2"}
	for _, id := range ids {
		rt.release[id] = make(chan struct{})
	}
	n.RegisterRuntime(rt)
	ctx := t.Context()
	for i, id := range ids {
		if err := n.RunTurn(ctx, TurnReq{TaskID: id, Runtime: "block", Workspace: "ws", Main: i >= 2}); err != nil {
			t.Fatal(err)
		}
		defer n.Cancel(id)
	}
	waitFor(t, "worker and foreground turn", func() bool { return len(rt.startedTasks()) >= 2 })
	for _, id := range rt.startedTasks() {
		if id != "main1" && id != "worker1" {
			t.Fatal("extra turn", id)
		}
	}
	close(rt.release["main1"])
	waitFor(t, "second foreground", func() bool { return len(rt.startedTasks()) == 3 })
	if rt.startedTasks()[2] != "main2" {
		t.Fatal("worker pool used foreground slot")
	}
	close(rt.release["worker1"])
	waitFor(t, "second worker", func() bool { return len(rt.startedTasks()) == 4 })
}

func TestClaudeHookPaths(t *testing.T) {
	exe := `D:\工作区 & Test's #1\bin\lifeagent.exe`
	command, args := claudeHook(exe, "hook")
	if runtime.GOOS == "windows" {
		if command != exe || len(args) != 1 || args[0] != "hook" {
			t.Fatal("command arguments were not preserved")
		}
	} else if args != nil || !strings.Contains(command, `Test'\''s`) || !strings.HasSuffix(command, "' hook") {
		t.Fatal("shell quoting was not preserved")
	}
	var settings struct {
		Hooks map[string][]struct {
			Actions []struct {
				Command   string
				Args      []string
				OnFailure string
			} `json:"hooks"`
		}
	}
	if err := json.Unmarshal([]byte(OutsideSettings(exe)), &settings); err != nil {
		t.Fatal(err)
	}
	hook := settings.Hooks["PermissionRequest"][0].Actions[0]
	if hook.OnFailure != "" {
		t.Fatal("outside approval must leave the native prompt available")
	}
	if runtime.GOOS == "windows" && (hook.Command != exe || len(hook.Args) != 1 || hook.Args[0] != "outside-hook") {
		t.Fatal("outside approval must launch directly")
	}
	cmd := "Get-Content '工作区' " + strings.Repeat("x", 2500)
	if input := agentInput("PowerShell", map[string]any{"command": cmd}); input != cmd {
		t.Fatal("approval must display the exact PowerShell command")
	}
}
