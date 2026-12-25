package work

import (
	"bytes"
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/yintamaa/life-agent/internal/node"
	"github.com/yintamaa/life-agent/internal/store"
	"github.com/yintamaa/life-agent/internal/triage"
	"github.com/yintamaa/life-agent/pkg/agent"
	model "github.com/yintamaa/life-agent/pkg/channel"
	"github.com/yintamaa/life-agent/pkg/todo"
)

func TestProjectComputerChanges(t *testing.T) {
	m := New(nil)
	var states []string
	m.OnNodes = func() {
		// List readers must see the new state without waiting for the caller's lock.
		nodes := m.Nodes(context.Background())
		if len(nodes) != 1 {
			t.Fatalf("nodes: %+v", nodes)
		}
		states = append(states, nodes[0].ProjectAccess)
	}
	old := &remoteLink{name: "studio", paired: true}
	next := &remoteLink{name: "studio", paired: true, info: node.Info{ProjectFolders: true}}
	m.replace(old)
	m.replace(next)
	m.Detach(old) // A superseded socket closing is not another disconnection.
	m.Detach(next)
	m.register(next)
	if strings.Join(states, ",") != "update,ready,,ready" {
		t.Fatalf("changed snapshots: %q", states)
	}
}

type fakeRT struct {
	mu    sync.Mutex
	specs []agent.Spec
}

// firstSpec waits for the runtime's first turn: nodes start runtimes asynchronously.
func (f *fakeRT) firstSpec(t *testing.T) agent.Spec {
	t.Helper()
	deadline := time.Now().Add(5 * time.Second)
	for {
		f.mu.Lock()
		if len(f.specs) > 0 {
			sp := f.specs[0]
			f.mu.Unlock()
			return sp
		}
		f.mu.Unlock()
		if time.Now().After(deadline) {
			t.Fatal("runtime never started")
		}
		time.Sleep(10 * time.Millisecond)
	}
}

func (f *fakeRT) Name() string                           { return "claude-code" }
func (f *fakeRT) Detect(context.Context) (string, error) { return "test", nil }
func (f *fakeRT) Run(ctx context.Context, spec agent.Spec, emit func(agent.Event)) error {
	f.mu.Lock()
	f.specs = append(f.specs, spec)
	turn := len(f.specs)
	f.mu.Unlock()
	for _, kv := range spec.Env {
		k, v, _ := strings.Cut(kv, "=")
		os.Setenv(k, v)
	}
	if spec.SessionID == "" {
		emit(agent.Event{Type: agent.EvSession, SessionID: "sess-1"})
	}
	if turn == 1 { // first turn needs approval for a push
		in, _ := json.Marshal(map[string]any{"tool_name": "Bash", "tool_input": map[string]any{"command": "git push origin feat"}})
		var out bytes.Buffer
		node.RunHook(bytes.NewReader(in), &out, 5*time.Second)
		emit(agent.Event{Type: agent.EvToolResult, Text: out.String()})
	}
	emit(agent.Event{Type: agent.EvResult, Text: "完成\n```reply\n好的，已处理\n```", CostUSD: 0.01})
	return nil
}

func waitStatus(t *testing.T, st *store.Store, id, want string) store.Task {
	t.Helper()
	deadline := time.Now().Add(5 * time.Second)
	for {
		tk, err := st.GetTask(context.Background(), id)
		if err == nil && tk.Status == want {
			return tk
		}
		if time.Now().After(deadline) {
			t.Fatalf("task %s status %q, want %q", id, tk.Status, want)
		}
		time.Sleep(20 * time.Millisecond)
	}
}

func TestMessageToTaskFlow(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	tri, _ := triage.New(triage.Config{})
	st, err := store.Open(filepath.Join(t.TempDir(), "t.db"), tri)
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	_ = st.UpsertConversation(ctx, model.Conversation{ID: "feishu:oc1", Source: "feishu", Platform: "feishu", NativeID: "oc1", Kind: "group", Title: "存储值班群"})
	_ = st.IngestMessages(ctx, []model.Message{{ID: "feishu:m1", ConversationID: "feishu:oc1", Source: "feishu", SenderName: "王五", Text: "bucket 列表接口 500 了，谁看下", Type: "text", SentAt: time.Now()}})

	m := New(st)
	wsDir := t.TempDir()
	n, err := node.New(node.Config{Name: "mac", DataDir: t.TempDir(), Workspaces: []node.Workspace{{Name: "repo", Path: wsDir}},
		Approval: node.Policy{Timeout: 10 * time.Second}}, m, "/bin/true")
	if err != nil {
		t.Fatal(err)
	}
	rt := &fakeRT{}
	n.RegisterRuntime(rt)
	go n.Serve(ctx)
	time.Sleep(100 * time.Millisecond)
	m.Attach(LocalLink{N: n})

	if _, err := m.Create(ctx, CreateReq{Instruction: "排查一下", Node: "mac", Workspace: "repo", Runtime: "codex"}); err == nil {
		t.Fatal("runtime not on node must be rejected")
	}
	if err := st.SavePersonal(ctx, todo.Change{ID: "personal", Title: "跟进告警"}); err != nil {
		t.Fatal(err)
	}
	task, err := m.Create(ctx, CreateReq{PersonalID: "personal", Instruction: "排查这个 500", ConversationID: "feishu:oc1", Node: "mac", Workspace: "repo", Runtime: "claude-code"})
	if err != nil {
		t.Fatal(err)
	}
	// The agent sees the conversation.
	prompt := rt.firstSpec(t).Prompt
	for _, want := range []string{"排查这个 500", "飞书 · 群聊「存储值班群」", "王五: bucket 列表接口 500 了", "```reply"} {
		if !strings.Contains(prompt, want) {
			t.Fatalf("prompt missing %q:\n%s", want, prompt)
		}
	}
	waitStatus(t, st, task.ID, store.TaskWaiting)
	pend, _ := st.ListApprovals(ctx, task.ID, true)
	if len(pend) != 1 || pend[0].Input != "git push origin feat" {
		t.Fatalf("pending approvals %+v", pend)
	}
	// Phone and laptop tap at the same time: first wins, second learns the outcome.
	if _, err := m.Decide(ctx, pend[0].ID, true, "phone"); err != nil {
		t.Fatal(err)
	}
	a, err := m.Decide(ctx, pend[0].ID, false, "laptop")
	if err != store.ErrAlreadyDecided || a.Status != "allowed" || a.DecidedBy != "phone" {
		t.Fatalf("second decision: %+v %v", a, err)
	}
	tk := waitStatus(t, st, task.ID, store.TaskIdle)
	items, err := st.PersonalTodos(ctx)
	if err != nil || len(items) != 1 || items[0].Done || len(items[0].Tasks) != 1 || items[0].Tasks[0].ID != task.ID || items[0].Tasks[0].Status != store.TaskIdle {
		t.Fatal(items, err)
	}
	if tk.SessionID != "sess-1" || !strings.Contains(tk.Result, "```reply") || tk.CostUSD != 0.01 {
		t.Fatalf("task after turn: %+v", tk)
	}
	evs, _ := st.TaskEvents(ctx, task.ID, 0, 0)
	if len(evs) < 5 || evs[0].Type != "user" {
		t.Fatalf("events: %+v", evs)
	}
	// Incremental fetch continues from the last seq.
	more, _ := st.TaskEvents(ctx, task.ID, evs[len(evs)-1].Seq, 0)
	if len(more) != 0 {
		t.Fatalf("expected no events after last seq, got %d", len(more))
	}

	// Follow-up resumes the same native session.
	if err := m.Continue(ctx, task.ID, "再补一个单测"); err != nil {
		t.Fatal(err)
	}
	waitStatus(t, st, task.ID, store.TaskIdle)
	rt.mu.Lock()
	if len(rt.specs) != 2 || rt.specs[1].SessionID != "sess-1" || rt.specs[1].Prompt != "再补一个单测" {
		t.Fatalf("follow-up spec %+v", rt.specs)
	}
	rt.mu.Unlock()
	if err := m.Close(ctx, task.ID); err != nil {
		t.Fatal(err)
	}
	active, pending, _ := st.WorkCounts(ctx)
	if active != 0 || pending != 0 {
		t.Fatalf("counts active=%d pending=%d", active, pending)
	}
}

func TestApprovalsExpireWhenTurnEnds(t *testing.T) {
	ctx := context.Background()
	tri, _ := triage.New(triage.Config{})
	st, err := store.Open(filepath.Join(t.TempDir(), "t.db"), tri)
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	m := New(st)
	_ = st.CreateTask(ctx, store.Task{ID: "t-0001", Title: "x", Status: store.TaskRunning, Node: "n", Workspace: "w", Runtime: "claude-code"})
	_ = m.ApprovalRequest(ctx, node.ApprovalReq{ID: "a1", TaskID: "t-0001", Tool: "Bash", Input: "git push", ExpiresAt: time.Now().Add(time.Hour)})
	if p, _ := st.ListApprovals(ctx, "t-0001", true); len(p) != 1 {
		t.Fatalf("want 1 pending, got %d", len(p))
	}
	_ = m.SessionEvent(ctx, "t-0001", agent.Event{Type: node.EvState, Text: node.StateCancelled, At: time.Now()})
	if p, _ := st.ListApprovals(ctx, "t-0001", true); len(p) != 0 {
		t.Fatalf("cancelled task must not leave pending approvals: %+v", p)
	}
	if _, pending, _ := st.WorkCounts(ctx); pending != 0 {
		t.Fatalf("badge count %d", pending)
	}
}

func TestPresetsAndNotices(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	tri, _ := triage.New(triage.Config{})
	st, err := store.Open(filepath.Join(t.TempDir(), "t.db"), tri)
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	m := New(st)
	m.Presets = []Preset{
		{Name: "dev", Title: "开发", Node: "mac", Workspace: "repo", Runtime: "claude-code", Instructions: "保持实现精简"},
		{Name: "client", Title: "客户端", Node: "laptop", Workspace: "client", Runtime: "claude-code"},
	}
	var mu sync.Mutex
	var notices []Notice
	m.OnNotice = func(n Notice) { mu.Lock(); notices = append(notices, n); mu.Unlock() }

	n, err := node.New(node.Config{Name: "mac", DataDir: t.TempDir(), Workspaces: []node.Workspace{{Name: "repo", Path: t.TempDir()}},
		Approval: node.Policy{Timeout: 10 * time.Second}}, m, "/bin/true")
	if err != nil {
		t.Fatal(err)
	}
	rt := &fakeRT{}
	n.RegisterRuntime(rt)
	go n.Serve(ctx)
	time.Sleep(100 * time.Millisecond)
	m.Attach(LocalLink{N: n})

	agents := m.Agents(ctx)
	if len(agents) != 2 || !agents[0].Available || agents[1].Available || agents[1].Reason == "" {
		t.Fatalf("agents %+v", agents)
	}
	if _, err := m.Create(ctx, CreateReq{Agent: "nope", Instruction: "x"}); err == nil {
		t.Fatal("unknown preset must fail")
	}
	task, err := m.Create(ctx, CreateReq{Agent: "dev", Instruction: "修个 bug"})
	if err != nil {
		t.Fatal(err)
	}
	if task.Agent != "dev" || task.Node != "mac" || task.Workspace != "repo" {
		t.Fatalf("preset not applied: %+v", task)
	}
	prompt := rt.firstSpec(t).Prompt
	if !strings.Contains(prompt, "## 你的设定\n保持实现精简") {
		t.Fatalf("standing instructions missing:\n%s", prompt)
	}
	waitStatus(t, st, task.ID, store.TaskWaiting)
	pend, _ := st.ListApprovals(ctx, task.ID, true)
	if _, err := m.Decide(ctx, pend[0].ID, true, "phone"); err != nil {
		t.Fatal(err)
	}
	waitStatus(t, st, task.ID, store.TaskIdle)
	// The durable state change precedes the task_done callback.
	waitFor(t, "completion notice", func() bool {
		mu.Lock()
		defer mu.Unlock()
		return len(notices) >= 2
	})
	mu.Lock()
	defer mu.Unlock()
	if len(notices) != 2 || notices[0].Kind != "approval" || notices[0].ID != pend[0].ID || notices[1].Kind != "task_done" || notices[1].TaskID != task.ID {
		t.Fatalf("notices %+v", notices)
	}
}

type presetLink struct{ NodeLink }

func (presetLink) Info(context.Context) node.Info {
	return node.Info{ReadOnlyTurns: true, Workspaces: []node.WorkspaceInfo{{Name: "repo"}},
		Runtimes: []node.RuntimeInfo{{Name: "claude-code"}, {Name: "codex"}}}
}

func TestCodexFirst(t *testing.T) {
	ctx := t.Context()
	m := New(nil)
	m.nodes["local"] = presetLink{}
	m.Presets = []Preset{
		{Name: "other", Node: "local", Workspace: "repo", Runtime: "claude-code"},
		{Name: "offline", Node: "away", Workspace: "repo", Runtime: "codex"},
		{Name: "first", Node: "local", Workspace: "repo", Runtime: "codex"},
		{Name: "second", Node: "local", Workspace: "repo", Runtime: "codex"},
	}
	for _, want := range []string{"first", "other"} {
		lead, err := m.defaultLead(ctx)
		assistant, err2 := m.AssistantAgent(ctx)
		if err != nil || err2 != nil || lead != want || assistant != want {
			t.Fatalf("want %s, got %s, %s (%v, %v)", want, lead, assistant, err, err2)
		}
		m.Team.Lead = "other"
	}
}
