package node

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func writeFile(t *testing.T, path, body string) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte(body), 0o644); err != nil {
		t.Fatal(err)
	}
}

const (
	sidWork  = "11111111-1111-1111-1111-111111111111"
	sidIdle  = "22222222-2222-2222-2222-222222222222"
	sidSDK   = "33333333-3333-3333-3333-333333333333"
	sidGone  = "44444444-4444-4444-4444-444444444444"
	sidReuse = "55555555-5555-5555-5555-555555555555"
	tidLive  = "01a26489-37f7-7572-8274-22dcfa0e0c67"
	tidExec  = "01a26489-0000-7572-8274-22dcfa0e0c67"
	tidDone  = "01a26489-1111-7572-8274-22dcfa0e0c67"
)

func fixture(t *testing.T) *outsideScanner {
	cl, cx := t.TempDir(), t.TempDir()
	reg := func(pid, sid, status, entry string) {
		writeFile(t, filepath.Join(cl, "sessions", pid+".json"),
			`{"pid":`+pid+`,"sessionId":"`+sid+`","cwd":"/src/app","kind":"interactive","entrypoint":"`+entry+`","status":"`+status+`","name":"app-1","startedAt":1796982526029,"updatedAt":1796982526029,"statusUpdatedAt":1796982600000}`)
	}
	reg("101", sidWork, "busy", "cli")
	reg("102", sidIdle, "idle", "claude-vscode")
	reg("103", sidSDK, "busy", "sdk-cli") // headless: someone else's
	reg("104", sidGone, "busy", "cli")    // process exited, file left behind
	reg("105", sidReuse, "busy", "cli")   // pid reused by another program
	writeFile(t, filepath.Join(cl, "projects", "-src-app", sidWork+".jsonl"), strings.Join([]string{
		`{"type":"ai-title","aiTitle":"登录修复"}`,
		`{"type":"user","timestamp":"2026-12-11T09:00:00Z","message":{"content":"修一下登录"}}`,
		`{"type":"assistant","timestamp":"2026-12-11T09:00:05Z","message":{"content":[{"type":"text","text":"先跑测试"}]}}`,
		`{"type":"assistant","timestamp":"2026-12-11T09:00:06Z","message":{"content":[{"type":"tool_use","name":"Bash","input":{"command":"go test ./..."}}]}}`,
		``}, "\n"))
	writeFile(t, filepath.Join(cl, "projects", "-src-app", sidIdle+".jsonl"), strings.Join([]string{
		`{"type":"assistant","timestamp":"2026-12-11T08:00:00Z","message":{"content":[{"type":"text","text":"改完了"}]}}`,
		``}, "\n"))

	day := filepath.Join(cx, "sessions", "2026", "12", "11")
	rollout := func(tid, originator string, lines ...string) {
		writeFile(t, filepath.Join(cx, "thread-writer-locks", tid+".lock"), "")
		head := `{"timestamp":"2026-12-11T09:57:29Z","type":"session_meta","payload":{"id":"` + tid + `","cwd":"/src/collie","originator":"` + originator + `","source":"vscode","timestamp":"2026-12-11T09:57:24Z"}}`
		writeFile(t, filepath.Join(day, "rollout-2026-12-11T17-57-24-"+tid+".jsonl"), strings.Join(append([]string{head}, lines...), "\n")+"\n")
	}
	rollout(tidLive, "codex-tui",
		`{"timestamp":"2026-12-11T09:58:00Z","type":"event_msg","payload":{"type":"task_started"}}`,
		`{"timestamp":"2026-12-11T09:58:01Z","type":"response_item","payload":{"type":"message","role":"user","content":[{"type":"input_text","text":"跑起来"}]}}`,
		`{"timestamp":"2026-12-11T09:58:02Z","type":"response_item","payload":{"type":"function_call","name":"shell","arguments":"{\"command\":\"make build\"}"}}`)
	rollout(tidExec, "codex_exec", `{"type":"event_msg","payload":{"type":"task_started"}}`)
	rollout(tidDone, "codex-tui") // its lock is not held: the thread ended
	writeFile(t, filepath.Join(cx, "session_index.jsonl"), `{"id":"`+tidLive+`","thread_name":"旧名字"}`+"\n"+`{"id":"`+tidLive+`","thread_name":"启动项目"}`+"\n")

	return &outsideScanner{
		claudeDir: cl, codexDir: cx,
		procs: func(_ context.Context, pids []int) map[int]string {
			return map[int]string{101: "claude", 102: "/usr/local/bin/node", 103: "claude", 105: "vim"}
		},
		held: func(_ context.Context, files []string) map[string]bool {
			return map[string]bool{tidLive + ".lock": true, tidExec + ".lock": true}
		},
	}
}

func TestOutsideScan(t *testing.T) {
	s := fixture(t)
	list := s.scan(context.Background())
	got := map[string]OutsideSession{}
	for _, o := range list {
		got[o.ID] = o
	}
	if len(list) != 3 {
		t.Fatalf("want 3 sessions (busy claude, idle claude, live codex), got %d: %+v", len(list), list)
	}
	w := got["claude:"+sidWork]
	if w.State != OutsideWorking || w.Title != "登录修复" || w.Where != "终端" || w.Tool != "Bash" || w.ToolInput != "go test ./..." ||
		w.TurnAt.IsZero() || w.LastText != "先跑测试" || w.PID != 101 {
		t.Errorf("working claude %+v", w)
	}
	i := got["claude:"+sidIdle]
	if i.State != OutsideIdle || i.Where != "VS Code" || i.Tool != "" || i.LastText != "改完了" || i.Title != "app-1" {
		t.Errorf("idle claude %+v", i)
	}
	c := got["codex:"+tidLive]
	if c.State != OutsideWorking || c.Title != "启动项目" || c.Where != "VS Code" || c.Cwd != "/src/collie" || c.Tool != "shell" || c.ToolInput != "make build" {
		t.Errorf("codex %+v", c)
	}
	if list[len(list)-1].State != OutsideIdle {
		t.Errorf("idle sessions sort last: %+v", list)
	}
}

func TestOutsideStates(t *testing.T) {
	s := fixture(t)
	writeFile(t, filepath.Join(s.claudeDir, "sessions", "101.json"),
		`{"pid":101,"sessionId":"`+sidWork+`","cwd":"/src/app","kind":"interactive","entrypoint":"cli","status":"waiting"}`)
	day := filepath.Join(s.codexDir, "sessions", "2026", "12", "11")
	f, _ := os.OpenFile(filepath.Join(day, "rollout-2026-12-11T17-57-24-"+tidLive+".jsonl"), os.O_APPEND|os.O_WRONLY, 0)
	_, _ = f.WriteString(`{"type":"event_msg","payload":{"type":"exec_approval_request"}}` + "\n")
	f.Close()
	got := map[string]OutsideSession{}
	for _, o := range s.scan(context.Background()) {
		got[o.ID] = o
	}
	if got["claude:"+sidWork].State != OutsideNeeds || got["codex:"+tidLive].State != OutsideNeeds {
		t.Fatalf("waiting / approval request → needs: %+v", got)
	}
	f, _ = os.OpenFile(filepath.Join(day, "rollout-2026-12-11T17-57-24-"+tidLive+".jsonl"), os.O_APPEND|os.O_WRONLY, 0)
	_, _ = f.WriteString(`{"type":"response_item","payload":{"type":"function_call_output","output":"ok"}}` + "\n" +
		`{"type":"event_msg","payload":{"type":"task_complete"}}` + "\n")
	f.Close()
	for _, o := range s.scan(context.Background()) {
		if o.ID == "codex:"+tidLive && (o.State != OutsideIdle || o.Tool != "") {
			t.Fatalf("finished turn → idle: %+v", o)
		}
	}
}

func TestOutsideEvents(t *testing.T) {
	s := fixture(t)
	if _, err := s.events("claude:"+sidWork, 0); err == nil {
		t.Fatal("nothing is readable before a scan lists it")
	}
	s.scan(context.Background())
	if _, err := s.events("claude:../../etc/passwd", 0); err == nil {
		t.Fatal("ids are looked up, never turned into paths")
	}
	evs, err := s.events("claude:"+sidWork, 0)
	if err != nil {
		t.Fatal(err)
	}
	if len(evs) != 3 || evs[0].Type != "user" || evs[1].Type != "text" || evs[2].Type != "tool" {
		t.Fatalf("events %+v", evs)
	}
	for i := 1; i < len(evs); i++ {
		if evs[i].Seq <= evs[i-1].Seq {
			t.Fatalf("seq not increasing: %+v", evs)
		}
	}
	// Incremental: nothing new, then one appended line (and a half-written one, left for later).
	if more, _ := s.events("claude:"+sidWork, evs[2].Seq); len(more) != 0 {
		t.Fatalf("nothing new expected, got %+v", more)
	}
	path := filepath.Join(s.claudeDir, "projects", "-src-app", sidWork+".jsonl")
	f, _ := os.OpenFile(path, os.O_APPEND|os.O_WRONLY, 0)
	_, _ = f.WriteString(`{"type":"user","message":{"content":[{"type":"tool_result","content":"PASS"}]}}` + "\n" + `{"type":"assist`)
	f.Close()
	more, err := s.events("claude:"+sidWork, evs[2].Seq)
	if err != nil || len(more) != 1 || more[0].Type != "tool_result" || more[0].Text != "PASS" {
		t.Fatalf("incremental %+v %v", more, err)
	}
}

func TestClipText(t *testing.T) {
	got := clipText("SDK MR [!17](https://example.com/mr/17) 已**合入**，见 `go test`\n第二行", 200)
	if got != "SDK MR !17 已合入，见 go test 第二行" {
		t.Fatalf("clipText %q", got)
	}
}

func TestOutsideDisabled(t *testing.T) {
	n := &Node{cfg: Config{Outside: OutsideConfig{Disabled: true}}}
	if _, err := n.OutsideEvents("claude:x", 0); err == nil {
		t.Fatal("disabled node must refuse")
	}
}
