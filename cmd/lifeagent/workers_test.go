package main

import (
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/yintamaa/life-agent/internal/store"
	"github.com/yintamaa/life-agent/internal/work"
	"github.com/yintamaa/life-agent/pkg/hubupdate"
	"github.com/yintamaa/life-agent/pkg/nodeupdate"
)

func TestMain(m *testing.M) {
	if len(os.Args) == 2 && (os.Args[1] == hubupdate.WorkerArg || os.Args[1] == nodeupdate.WorkerArg) {
		main()
		return
	}
	os.Exit(m.Run())
}

// Go through the real launcher, separate Node and Hub processes, CLI adapter,
// browser/phone HTTP routes, private node administration and durable queue.
func TestHotUpgrade(t *testing.T) {
	dir := t.TempDir()
	t.Setenv("PATH", dir)
	t.Setenv("HOME", dir)
	t.Setenv("LIFEAGENT_FEISHU_PERSONAL_TOKEN", "test")
	t.Setenv("LIFEAGENT_GITHUB_TOKEN", "test")
	t.Setenv("LIFEAGENT_UX_PREVIEW", t.TempDir())
	write := func(path, data string) {
		t.Helper()
		if err := os.WriteFile(filepath.Join(dir, path), []byte(data), 0700); err != nil {
			t.Fatal(err)
		}
	}
	// Native resume checks both the saved workspace and the previous
	// writer. Supply an isolated CLI database and an empty holder list.
	t.Setenv("ANTIGRAVITY_CLI_CONFIG_DIR", dir)
	const session = "22222222-2222-4222-a222-222222222222"
	if err := os.Mkdir(filepath.Join(dir, "conversations"), 0700); err != nil {
		t.Fatal(err)
	}
	write("conversations/"+session+".db", "")
	write("lsof", "#!/bin/sh\nexit 1\n")
	db, err := sql.Open("sqlite", filepath.Join(dir, "conversation_summaries.db"))
	if err != nil {
		t.Fatal(err)
	}
	if _, err = db.Exec("CREATE TABLE conversation_summaries(conversation_id TEXT,title TEXT,workspace_uris TEXT,last_modified_time TEXT,parent_conversation_id TEXT,nesting_depth INTEGER)"); err != nil {
		t.Fatal(err)
	}
	uris, _ := json.Marshal([]string{(&url.URL{Scheme: "file", Path: dir}).String()})
	if _, err = db.Exec("INSERT INTO conversation_summaries VALUES(?,'name',?,'2026-12-01T00:00:00Z','',0)", session, string(uris)); err != nil {
		t.Fatal(err)
	}
	db.Close()
	write("agy", `#!/bin/sh
test -z "$LIFEAGENT_FEISHU_PERSONAL_TOKEN$LIFEAGENT_GITHUB_TOKEN$LIFEAGENT_UX_PREVIEW" || exit 9
case "$1" in
--version) echo 'agy 1.6.2';;
login) exit 0;;
models) echo 'sample  Sample Model';;
--help) echo '  usage   Show quota';;
usage)
  echo probe >> "$0.probes"
  test -f "$0.offline" && exit 1
  echo '{"status":"SUCCESS","command":{"data":{"buckets":[{"remaining_fraction":0.5,"window":"5h"}]}}}';;
--disable-slash-commands)
  echo "$$" >>calls
  echo '{"event":"start","conversation_id":"22222222-2222-4222-a222-222222222222"}'
  case "$*" in
    *--conversation*) text=followup;;
    *) while [ ! -f release ]; do /bin/sleep 0.05; done; text=first;;
  esac
  echo '{"event":"result","result":{"conversation_id":"22222222-2222-4222-a222-222222222222","status":"SUCCESS","response":"'$text'"}}';;
*) exit 1;;
esac
`)
	cfg := fmt.Sprintf(`listen: 127.0.0.1:0
data_dir: %q
push: {disabled: true}
node:
  enabled: true
  name: desktop
  agy: {enabled: true, path: %q}
  outside: {disabled: true}
  workspaces:
    - {name: repo, path: %q}
`, dir, filepath.Join(dir, "agy"), dir)
	write("config.yaml", cfg)
	ctx, cancel := context.WithCancel(t.Context())
	done := make(chan error, 1)
	go func() {
		// Same startup as run, with an explicit cancellation for the test.
		done <- launch(ctx, filepath.Join(dir, "config.yaml"), false, false, false)
	}()
	t.Cleanup(func() {
		write("release", "")
		cancel()
		select {
		case err := <-done:
			if err != nil {
				t.Error(err)
			}
		case <-time.After(30 * time.Second):
			t.Error("launcher did not stop")
		}
	})
	wait := func(what string, f func() bool) {
		t.Helper()
		for end := time.Now().Add(20 * time.Second); time.Now().Before(end); {
			if f() {
				return
			}
			time.Sleep(40 * time.Millisecond)
		}
		t.Fatal(what)
	}
	var first hubupdate.Status
	wait("waiting for processes", func() bool { var err error; first, err = hubupdate.Command(ctx, dir, "status"); return err == nil })
	if first.Node == nil || first.Hub == nil || first.Node.PID == first.Hub.PID || !first.Hub.Preview || first.Node.Preview {
		t.Fatal(first)
	}
	client := http.Client{Timeout: 10 * time.Second}
	defer client.CloseIdleConnections()
	addr := "http://" + first.Address
	api := func(path, body, ua string, response any) {
		t.Helper()
		method := "GET"
		if body != "" {
			method = "POST"
		}
		req, err := http.NewRequestWithContext(ctx, method, addr+path, strings.NewReader(body))
		if err != nil {
			t.Fatal(err)
		}
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("X-Lifeagent-Admin", "1")
		req.Header.Set("Origin", addr)
		if ua != "" {
			req.Header.Set("User-Agent", ua)
		}
		resp, err := client.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		defer resp.Body.Close()
		if resp.StatusCode/100 != 2 {
			t.Fatal(path, resp.Status)
		}
		if response != nil {
			if err := json.NewDecoder(resp.Body).Decode(response); err != nil {
				t.Fatal(err)
			}
		}
	}
	var panel struct{ Active string }
	api("/api/this-node", "", "", &panel)
	if panel.Active != "local" {
		t.Fatal(panel)
	}
	type snapshot struct {
		Runtime, Status string
		At              int64
		Result          *struct{ Windows []any }
	}
	quota := func() snapshot {
		var rows []snapshot
		api("/api/usage/quota", "", "", &rows)
		for _, row := range rows {
			if row.Runtime == "agy" {
				return row
			}
		}
		t.Fatal("missing agy")
		return snapshot{}
	}
	wait("automatic quota check", func() bool { return quota().At > 0 })
	at := quota().At
	write("agy.offline", "")
	checkQuota := func(status, calls string) {
		t.Helper()
		q := quota()
		probes, err := os.ReadFile(filepath.Join(dir, "agy.probes"))
		if err != nil || string(probes) != calls || q.At != at || q.Status != status || q.Result == nil || len(q.Result.Windows) != 1 {
			t.Fatalf("lost quota or repeated check: %+v, probes %q, %v", q, probes, err)
		}
	}
	var initial store.Task
	api("/api/tasks", `{"runtime":"agy","workspace":"repo","node":"desktop","instruction":"hold"}`, "", &initial)
	path := "/api/tasks/" + initial.ID
	type detail struct {
		store.Task
		Controls work.TaskControls `json:"controls"`
	}
	read := func(ua string) detail { var d detail; api(path, "", ua, &d); return d }
	wait("first turn", func() bool { return read("").SessionID != "" })
	task := read("")
	action, _ := json.Marshal(work.TaskAction{Mode: "queue", Text: "next", TurnAt: task.TurnAt})
	api(path+"/action", string(action), "", nil)
	held := read("").Controls.Pending
	if held == nil {
		t.Fatal("queue empty")
	}
	write("config.yaml", strings.Replace(cfg, "name: desktop", "name: changed", 1))
	rejected, err := hubupdate.Command(ctx, dir, "upgrade")
	if err == nil || rejected.Hub.PID != first.Hub.PID {
		t.Fatal("accepted a node identity change")
	}
	write("config.yaml", cfg+"extensions:\n  - {enabled: true, dir: missing-extension}\n")
	rejected, err = hubupdate.Command(ctx, dir, "upgrade")
	if err == nil || !strings.Contains(err.Error(), "扩展配置无效") || rejected.Hub == nil || *rejected.Hub != *first.Hub {
		t.Fatal("a missing extension must fail before stopping the old Hub", rejected, err)
	}
	write("config.yaml", cfg)
	for _, op := range []string{"upgrade", "rollback"} {
		after, err := hubupdate.Command(ctx, dir, op)
		if err != nil || after.Hub.PID == first.Hub.PID || after.Node.PID != first.Node.PID {
			t.Fatal(after, err)
		}
		if op == "upgrade" {
			checkQuota("ok", "probe\n")
			api("/api/usage/quota?node=desktop&runtime=agy", "", "", nil)
		}
		checkQuota("failed", "probe\nprobe\n")
		for _, ua := range []string{"", "LifeAgentAndroid/0.5.0", "LifeAgentIOS/0.3.0", "LifeAgentAndroid/0.6.0", "LifeAgentIOS/0.4.0"} {
			cur := read(ua)
			if cur.Status != store.TaskRunning || cur.SessionID != task.SessionID || cur.Controls.Pending == nil || cur.Controls.Pending.ID != held.ID {
				t.Fatal("lost turn or pending input", ua)
			}
		}
		first = after
	}
	proc, err := os.FindProcess(first.Hub.PID)
	if err != nil {
		t.Fatal(err)
	}
	defer proc.Release()
	if err := proc.Kill(); err != nil {
		t.Fatal(err)
	}
	write("release", "")
	wait("result during Hub recovery", func() bool {
		status, err := hubupdate.Command(ctx, dir, "status")
		if err != nil || status.Hub == nil || status.Hub.PID == first.Hub.PID {
			return false
		}
		if first.Node.PID != status.Node.PID {
			t.Fatal("node restarted")
		}
		cur := read("")
		if cur.Status == store.TaskFailed || (cur.Controls.Pending != nil && cur.Controls.Pending.Error != "") {
			t.Fatalf("turn %s: %s, pending %+v", cur.Status, cur.Error, cur.Controls.Pending)
		}
		return cur.Status == store.TaskIdle && cur.Result == "followup" && cur.Controls.Pending == nil && cur.SessionID == task.SessionID
	})
	checkQuota("failed", "probe\nprobe\n")
	if err := os.Remove(filepath.Join(dir, "agy.offline")); err != nil {
		t.Fatal(err)
	}
	api("/api/usage/quota?node=desktop&runtime=agy", "", "", nil)
	if fresh := quota(); fresh.Status != "ok" || fresh.At <= at {
		t.Fatal("quota did not recover", fresh)
	}
	data, err := os.ReadFile(filepath.Join(dir, "calls"))
	if err != nil || len(strings.Fields(string(data))) != 2 {
		t.Fatalf("expected two CLI invocations: %s %v", data, err)
	}
}
