package work

import (
	"context"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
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
		{ID: "claude:1", State: node.OutsideIdle, UpdatedAt: time.Now()},
		{ID: "claude:2", State: node.OutsideWorking, Tool: "Bash", ToolInput: "go test ./...", UpdatedAt: time.Now().Add(-time.Hour)},
	}
	m.SetOutside("mac", a, list)
	m.SetOutside("mac", a, list) // unchanged: no second notification
	got := m.Outside()
	if notified != 1 || len(got) != 2 || got[0].ID != "claude:2" || got[0].Activity != "跑测试" || got[0].Node != "mac" || got[1].Activity != "" {
		t.Fatalf("notified %d, list %+v", notified, got)
	}
	// A report from a connection that was replaced is dropped.
	b := &remoteLink{name: "mac"}
	m.replace(b)
	m.SetOutside("mac", a, nil)
	if len(m.Outside()) != 2 {
		t.Fatal("stale link overwrote the snapshot")
	}
	if _, err := m.OutsideEvents(context.Background(), "mac", "claude:9", 0); err != ErrOutsideGone {
		t.Fatalf("unlisted id: %v", err)
	}
	// Offline: the old link going away leaves the new one's list; the current one clears it.
	m.Detach(a)
	if len(m.Outside()) != 2 {
		t.Fatal("detaching a replaced link must not clear")
	}
	m.Detach(b)
	if len(m.Outside()) != 0 || notified != 2 {
		t.Fatalf("offline node still listed (notified %d)", notified)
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
	cancel()
	cl.Close()
	waitOnline(t, m, "laptop", false)
	if len(m.Outside()) != 0 {
		t.Fatal("offline node's sessions still listed")
	}
}
