package work

import (
	"context"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/yintamaa/life-agent/internal/node"
	"github.com/yintamaa/life-agent/internal/store"
	"github.com/yintamaa/life-agent/internal/triage"
)

func TestOutsideSnapshots(t *testing.T) {
	m := New(nil)
	notified := 0
	m.OnOutside = func() { notified++ }
	a := &remoteLink{name: "mac"}
	m.replace(a)
	list := []node.OutsideSession{
		{ID: "claude:11111111-1111", Runtime: "claude-code", SessionID: "11111111-1111", State: node.OutsideIdle, UpdatedAt: time.Now()},
		{ID: "claude:22222222-2222", Runtime: "claude-code", SessionID: "22222222-2222", State: node.OutsideWorking, Tool: "Bash", ToolInput: "go test ./...", UpdatedAt: time.Now().Add(-time.Hour)},
		{ID: "claude:x; rm -rf ~", Runtime: "claude-code", SessionID: "x; rm -rf ~"}, // malformed: dropped
	}
	m.SetOutside("mac", a, list)
	m.SetOutside("mac", a, list) // unchanged: no second notification
	got := m.Outside()
	if notified != 1 || len(got) != 2 || got[0].ID != "claude:22222222-2222" || got[0].Activity != "跑测试" || got[0].Node != "mac" || got[1].Activity != "" {
		t.Fatalf("notified %d, list %+v", notified, got)
	}
	if _, err := m.OutsideEvents(context.Background(), "mac", "claude:9", 0); err != ErrOutsideGone {
		t.Fatalf("unlisted id: %v", err)
	}
	// A new connection under the same name: the old one's list is gone, and its late reports are dropped.
	b := &remoteLink{name: "mac"}
	m.replace(b)
	m.SetOutside("mac", a, list)
	if len(m.Outside()) != 0 {
		t.Fatal("a replaced connection's sessions are still listed")
	}
	m.SetOutside("mac", b, list[:1])
	if len(m.Outside()) != 1 {
		t.Fatal("the current connection's report is not listed")
	}
	// The in-process path only speaks for the in-process node.
	if err := m.OutsideSessions(context.Background(), "mac", list); err != nil || len(m.Outside()) != 1 {
		t.Fatal("an in-process report overwrote a remote node's list")
	}
	m.Detach(a)
	if len(m.Outside()) != 1 {
		t.Fatal("detaching a replaced link must not clear")
	}
	m.Detach(b)
	if len(m.Outside()) != 0 {
		t.Fatal("offline node still listed")
	}
}

// A Codex thread on a remote node: listed through the link, transcript read through it.
func TestOutsideOverLink(t *testing.T) {
	if _, err := exec.LookPath("lsof"); err != nil {
		t.Skip("lsof not available")
	}
	ctx := context.Background()
	tri, _ := triage.New(triage.Config{})
	st, err := store.Open(filepath.Join(t.TempDir(), "hub.db"), tri)
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	m := New(st)
	mux := http.NewServeMux()
	mux.HandleFunc("GET /api/node", m.ServeNode)
	ts := httptest.NewServer(mux)
	defer ts.Close()

	cx := t.TempDir()
	tid := "01a26489-37f7-7572-8274-22dcfa0e0c67"
	lock := filepath.Join(cx, "thread-writer-locks", tid+".lock")
	day := filepath.Join(cx, "sessions", "2026", "12", "11")
	for _, d := range []string{filepath.Dir(lock), day} {
		_ = os.MkdirAll(d, 0o755)
	}
	held, err := os.Create(lock) // this test process is the "live writer"
	if err != nil {
		t.Fatal(err)
	}
	defer held.Close()
	_ = os.WriteFile(filepath.Join(day, "rollout-x-"+tid+".jsonl"), []byte(
		`{"type":"session_meta","payload":{"id":"`+tid+`","cwd":"/src/collie","originator":"codex-tui","source":"cli"}}`+"\n"+
			`{"type":"event_msg","payload":{"type":"task_started"}}`+"\n"+
			`{"type":"response_item","payload":{"type":"message","role":"user","content":[{"type":"input_text","text":"跑起来"}]}}`+"\n"), 0o644)

	nodeDir := t.TempDir()
	n, err := node.New(node.Config{Name: "laptop", DataDir: nodeDir,
		Outside: node.OutsideConfig{AgyDir: t.TempDir(), ClaudeDir: t.TempDir(), CodexDir: cx}}, nil, "/bin/true")
	if err != nil {
		t.Fatal(err)
	}
	cl, err := node.NewClient(ts.URL, "", n, filepath.Join(nodeDir, "link"))
	if err != nil {
		t.Fatal(err)
	}
	nctx, cancel := context.WithCancel(ctx)
	defer cancel()
	go cl.Run(nctx)
	go n.WatchOutside(nctx)
	waitOnline(t, m, "laptop", true)
	var list []OutsideSession
	deadline := time.Now().Add(5 * time.Second)
	for len(list) == 0 && time.Now().Before(deadline) {
		time.Sleep(20 * time.Millisecond)
		list = m.Outside()
	}
	if len(list) != 1 || list[0].ID != "codex:"+tid || list[0].State != node.OutsideWorking || list[0].Node != "laptop" || list[0].Where != "终端" {
		t.Fatalf("outside %+v", list)
	}
	evs, err := m.OutsideEvents(ctx, "laptop", "codex:"+tid, 0)
	if err != nil || len(evs) != 1 || evs[0].Type != "user" || evs[0].Text != "跑起来" {
		t.Fatalf("events %+v %v", evs, err)
	}
	m.mu.RLock()
	link := m.nodes["laptop"]
	m.mu.RUnlock()
	if err := link.ControlOutside(ctx, node.ControlRequest{ID: "codex:" + tid, Action: "attach"}); err == nil || !strings.Contains(err.Error(), "未开启") {
		t.Fatalf("remote control opt-in: %v", err)
	}
	cancel()
	cl.Close()
	waitOnline(t, m, "laptop", false)
	if len(m.Outside()) != 0 {
		t.Fatal("offline node's sessions still listed")
	}
}

type forkLink struct {
	*remoteLink
	turns []node.TurnReq
}

func (l *forkLink) RunTurn(_ context.Context, r node.TurnReq) error {
	l.turns = append(l.turns, r)
	return nil
}

func TestTakeover(t *testing.T) {
	for _, state := range []string{node.OutsideIdle, node.OutsideStopped} {
		t.Run(state, func(t *testing.T) { testTakeover(t, state) })
	}
}

func testTakeover(t *testing.T, sourceState string) {
	ctx := context.Background()
	tri, _ := triage.New(triage.Config{})
	st, err := store.Open(filepath.Join(t.TempDir(), "hub.db"), tri)
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	m := New(st)
	l := &forkLink{remoteLink: &remoteLink{name: "mac", info: node.Info{Runtimes: []node.RuntimeInfo{{Name: "codex"}}, Workspaces: []node.WorkspaceInfo{{Name: "here", Path: "/src"}}}}}
	m.replace(l)
	o := node.OutsideSession{ID: "codex:abcd1234", SessionID: "abcd1234", State: node.OutsideIdle, Cwd: "/src", Runtime: "codex"}
	req := CreateReq{Node: "mac", OutsideID: o.ID, Instruction: "next", Runtime: "wrong", Workspace: "wrong"}
	reject := func() {
		t.Helper()
		if _, err := m.Create(ctx, req); err == nil || len(l.turns) > 0 {
			t.Fatal("unexpected dispatch")
		}
	}
	reject()
	m.SetOutside("mac", l, []node.OutsideSession{o})
	reject() // legacy node
	l.info.ForkTurns = true
	l.info.Workspaces[0].Worktree = true
	reject()
	l.info.Workspaces[0].Worktree = false
	for _, state := range []string{node.OutsideWorking, node.OutsideNeeds} {
		o.State = state
		m.SetOutside("mac", l, []node.OutsideSession{o})
		reject()
	}
	o.State = sourceState
	m.SetOutside("mac", l, []node.OutsideSession{o})
	task, err := m.Create(ctx, req)
	if err != nil {
		t.Fatal(err)
	}
	if r := l.turns[0]; r.ForkFrom != o.SessionID || r.Runtime != "codex" || r.Workspace != "here" || r.SessionID != "" || r.Prompt != "next" {
		t.Fatal(r)
	}
	idle, child := store.TaskIdle, "child"
	if err := st.UpdateTask(ctx, task.ID, store.TaskPatch{Status: &idle, SessionID: &child}); err != nil {
		t.Fatal(err)
	}
	if err := m.Continue(ctx, task.ID, "again"); err != nil {
		t.Fatal(err)
	}
	if r := l.turns[1]; r.ForkFrom != "" || r.SessionID != child {
		t.Fatal(r)
	}
}

func TestAgyResumeOriginal(t *testing.T) {
	ctx := context.Background()
	tri, _ := triage.New(triage.Config{})
	st, err := store.Open(filepath.Join(t.TempDir(), "hub.db"), tri)
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	m := New(st)
	l := &forkLink{remoteLink: &remoteLink{name: "mac", info: node.Info{Runtimes: []node.RuntimeInfo{{Name: "agy"}}, Workspaces: []node.WorkspaceInfo{{Name: "here", Path: "/src"}}}}}
	m.replace(l)
	id := "11111111-1111-1111-1111-111111111111"
	o := node.OutsideSession{ID: "agy:" + id, SessionID: id, State: node.OutsideStopped, Cwd: "/src", Runtime: "agy", ResumeOriginal: true}
	req := CreateReq{Node: "mac", OutsideID: o.ID, Instruction: "next"}
	m.SetOutside("mac", l, []node.OutsideSession{o})
	if _, err := m.Create(ctx, req); err == nil {
		t.Fatal("missing explicit consent")
	}
	req.ResumeOriginal = true
	o.State = node.OutsideIdle
	m.SetOutside("mac", l, []node.OutsideSession{o})
	if _, err := m.Create(ctx, req); err == nil {
		t.Fatal("open session")
	}
	o.State = node.OutsideStopped
	m.SetOutside("mac", l, []node.OutsideSession{o})
	if _, err := m.Create(ctx, req); err != nil || len(l.turns) != 1 || l.turns[0].ForkFrom != "" || l.turns[0].SessionID != id {
		t.Fatal(l.turns, err)
	}
}
