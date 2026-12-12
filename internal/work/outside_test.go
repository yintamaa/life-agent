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

	"github.com/yintamaa/life-agent/internal/agent"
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
		Outside: node.OutsideConfig{ClaudeDir: t.TempDir(), CodexDir: cx}}, nil, "/bin/true")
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

type liveNoteLink struct {
	NodeLink
	sent   []node.ControlRequest
	events []node.OutsideEvent
}

func (l *liveNoteLink) Name() string                   { return "desk" }
func (l *liveNoteLink) Info(context.Context) node.Info { return node.Info{} }
func (l *liveNoteLink) ControlOutside(_ context.Context, r node.ControlRequest) error {
	l.sent = append(l.sent, r)
	return nil
}
func (l *liveNoteLink) OutsideEvents(context.Context, string, int64) ([]node.OutsideEvent, error) {
	return l.events, nil
}

func TestOutsideNoteWorkflow(t *testing.T) {
	ctx := context.Background()
	m, st, _ := assistantRig(t, func(sp agent.Spec) string { return "知道了" })
	l := &liveNoteLink{}
	m.Attach(l)
	session := node.OutsideSession{ID: "codex:11111111", Runtime: "codex", SessionID: "11111111", State: node.OutsideIdle, Title: "本机项目", Control: &node.Control{Lease: "first"}}
	m.SetOutside(l.Name(), l, []node.OutsideSession{session})
	if strings.Contains(m.snapshot(ctx), session.Title) {
		t.Fatal("ungranted target leaked")
	}
	session.Control = &node.Control{Lease: "first", Delegate: true}
	m.SetOutside(l.Name(), l, []node.OutsideSession{session})
	name := outsideAgent(m.Outside()[0])
	if !strings.Contains(m.snapshot(ctx), name) {
		t.Fatal("missing delegated session")
	}
	main, err := m.Ask(ctx, "test")
	if err != nil {
		t.Fatal(err)
	}
	waitFor(t, "main idle", func() bool { v, _ := st.GetTask(ctx, main.ID); return v.Status == store.TaskIdle })
	act := action{Agent: name, Title: "复用原会话", Instruction: "检查接口", DoneWhen: []string{"报告结果"}}
	_, nid, err := m.startNote(ctx, main, act)
	if err != nil {
		t.Fatal(err)
	}
	if len(l.sent) != 1 || l.sent[0].ID != session.ID || l.sent[0].Action != "dispatch" {
		t.Fatal(l.sent)
	}
	if _, _, err = m.startNote(ctx, main, act); err == nil {
		t.Fatal("duplicate note")
	}
	note, _ := st.GetNote(ctx, nid)
	task, _ := st.GetTask(ctx, note.TaskID)
	if task.Team == nil || task.Team.Receipt == "" || !strings.Contains(l.sent[0].Text, task.Team.Receipt) {
		t.Fatal(task)
	}
	l.events = []node.OutsideEvent{{Event: agent.Event{Type: agent.EvText, Text: "无关回答"}}}
	m.assistantTick(ctx)
	if v, _ := st.GetNote(ctx, nid); v.State != store.NoteRunning {
		t.Fatal(v)
	}
	l.events = append(l.events, node.OutsideEvent{Event: agent.Event{Type: agent.EvText, Text: "检查通过\n" + task.Team.Receipt}})
	m.assistantTick(ctx)
	if v, _ := st.GetNote(ctx, nid); v.State != store.NoteReview {
		t.Fatal(v)
	}
	if v, _ := st.GetTask(ctx, note.TaskID); v.Result != "检查通过" {
		t.Fatal(v)
	}
	if err = m.Continue(ctx, task.ID, "复查"); err != nil {
		t.Fatal(err)
	}
	m.assistantTick(ctx)
	if v, _ := st.GetNote(ctx, nid); v.State != store.NoteRunning {
		t.Fatal("stale result", v)
	}
	session.Control = &node.Control{Lease: "different", Delegate: true}
	m.SetOutside(l.Name(), l, []node.OutsideSession{session})
	if _, ok := m.outsideTarget(name); ok {
		t.Fatal("grant survived rejoin")
	}
	time.Sleep(100 * time.Millisecond)
}
