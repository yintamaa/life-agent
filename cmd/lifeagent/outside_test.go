package main

import (
	"context"
	"database/sql"
	"encoding/json"
	"net"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/yintamaa/life-agent/internal/api"
	"github.com/yintamaa/life-agent/internal/config"
	"github.com/yintamaa/life-agent/internal/node"
	"github.com/yintamaa/life-agent/internal/node/agyterminal"
	"github.com/yintamaa/life-agent/internal/store"
	"github.com/yintamaa/life-agent/internal/triage"
	"github.com/yintamaa/life-agent/internal/work"
	"github.com/yintamaa/life-agent/pkg/firststart"
	"github.com/yintamaa/life-agent/pkg/localproc"
)

func TestFirstStartFindsLiveAgy(t *testing.T) {
	if _, err := exec.LookPath("lsof"); err != nil {
		if _, err := os.Stat("/usr/sbin/lsof"); err != nil {
			t.Skip("requires lsof for live detection")
		}
	}
	t.Run("unpaired", func(t *testing.T) { checkAgyWindows(t, false, false) })
	t.Run("default with paired idle terminal", func(t *testing.T) { checkAgyWindows(t, true, false) })
	t.Run("explicit live only and read only", func(t *testing.T) { checkAgyWindows(t, true, true) })
}

// A stale presence file is history, never a controllable terminal. Even with
// control enabled an ordinary agy window has no paired input channel.
func checkAgyWindows(t *testing.T, paired, restricted bool) {
	// Keep the socket path short enough for the macOS limit.
	root, err := os.MkdirTemp("", "agy-")
	if err != nil {
		t.Fatal(err)
	}
	defer os.RemoveAll(root)
	t.Setenv("CLAUDE_CONFIG_DIR", t.TempDir())
	t.Setenv("CODEX_HOME", t.TempDir())
	t.Setenv("ANTIGRAVITY_CLI_CONFIG_DIR", root)
	check := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	raw, err := firststart.SourceConfig(root, func(firststart.Tool) (string, error) { return "", os.ErrNotExist })
	check(err)
	path := filepath.Join(root, "config.yaml")
	check(createConfig(path, raw))
	cfg, err := config.Load(path)
	check(err)
	if !defaultLocalOutside(cfg.Node.Outside) {
		t.Fatal("unexpected discovery scope")
	}
	if restricted {
		cfg.Node.Outside.LiveOnly = true
		cfg.Node.Outside.Control = false
	}
	cfg.Node.DataDir = t.TempDir()
	idx, err := sql.Open("sqlite", filepath.Join(root, "conversation_summaries.db"))
	check(err)
	defer idx.Close()
	_, err = idx.Exec(`CREATE TABLE conversation_summaries(conversation_id TEXT,title TEXT,workspace_uris TEXT,last_modified_time TEXT,parent_conversation_id TEXT,nesting_depth INTEGER)`)
	check(err)
	const current = "11111111-1111-1111-1111-111111111111"
	const stale = "22222222-2222-2222-2222-222222222222"
	for _, id := range []string{current, stale} {
		_, err = idx.Exec(`INSERT INTO conversation_summaries VALUES(?, 'window','["file:///project"]','2026-12-22T12:00:00Z','',0)`, id)
		check(err)
		for name, contents := range map[string]string{
			"presence/" + id + ".lock":                                 "",
			"conversations/" + id + ".db":                              "",
			"brain/" + id + "/.system_generated/logs/transcript.jsonl": `{"type":"PLANNER_RESPONSE","content":"visible reply","thinking":"private reasoning"}` + "\n",
		} {
			p := filepath.Join(root, name)
			check(os.MkdirAll(filepath.Dir(p), 0700))
			check(os.WriteFile(p, []byte(contents), 0600))
		}
	}
	lock, err := os.Open(filepath.Join(root, "presence", current+".lock"))
	check(err)
	defer lock.Close()
	// The idle CLI has already released its database. Only the presence
	// lock is open. A valid socket still cannot override a read-only choice.
	if paired {
		dir := filepath.Join(root, "life-agent")
		check(localproc.PrivateDir(dir, true))
		socket := filepath.Join(dir, strconv.Itoa(os.Getpid())+"-test.sock")
		listener, err := net.Listen("unix", socket)
		check(err)
		defer listener.Close()
		check(localproc.ProtectSocket(socket))
	}
	tri, err := triage.New(cfg.Triage)
	check(err)
	db, err := store.Open(filepath.Join(t.TempDir(), "hub.db"), tri)
	check(err)
	defer db.Close()
	hub := work.New(db)
	defer hub.Wait()
	srv := api.NewServer(db, nil, nil, nil)
	srv.Work = hub
	web, phone := srv.Handler(), srv.PhoneHandler()
	n, err := node.New(cfg.Node.Config, hub, "")
	check(err)
	link := work.LocalLink{N: n}
	reported := make(chan struct{}, 1)
	hub.OnOutside = func() {
		select {
		case reported <- struct{}{}:
		default:
		}
	}
	hub.Attach(link)
	ctx, cancel := context.WithCancel(t.Context())
	done := make(chan struct{})
	go func() { defer close(done); n.WatchOutside(ctx) }()
	defer func() { cancel(); <-done }()
	select {
	case <-reported:
	case <-time.After(8 * time.Second):
		t.Fatal("no first snapshot")
	}
	clients := []string{"Web", "LifeAgentAndroid/0.6.6", "LifeAgentIOS/0.2"}
	read := func(client, path string) *httptest.ResponseRecorder {
		r := httptest.NewRequest("GET", path, nil)
		w := httptest.NewRecorder()
		if client == "Web" {
			web.ServeHTTP(w, r)
		} else {
			r.Header.Set("User-Agent", client)
			phone(false, w, r)
		}
		return w
	}
	const events = "/api/outside/local/agy:" + current + "/events"
	for _, client := range clients {
		reply := read(client, "/api/outside")
		var windows []work.OutsideSession
		check(json.Unmarshal(reply.Body.Bytes(), &windows))
		byID := make(map[string]work.OutsideSession)
		for _, window := range windows {
			byID[window.SessionID] = window
		}
		active, found := byID[current]
		if reply.Code != 200 || !found || active.State == node.OutsideStopped {
			t.Fatalf("%s: missing live terminal, got %+v", client, windows)
		}
		reason := "unpaired"
		if restricted {
			reason = "disabled"
		} else if paired {
			reason = ""
		}
		if reason == "" {
			if active.Control == nil || active.Control.Channel != agyterminal.Channel || active.Control.Lease != "" || active.PID != os.Getpid() {
				t.Fatalf("%s: expected the paired terminal before attach, got %+v", client, active)
			}
		} else if active.Control != nil {
			t.Fatalf("%s: unexpected control in %s window", client, reason)
		}
		if active.ControlReason != reason {
			t.Fatalf("%s: control_reason = %q, want %q", client, active.ControlReason, reason)
		}
		messages := read(client, events)
		if messages.Code != 200 || !strings.Contains(messages.Body.String(), "visible reply") || strings.Contains(messages.Body.String(), "private reasoning") {
			t.Fatalf("%s: unexpected visible events", client)
		}
		history, found := byID[stale]
		saved := read(client, "/api/outside/local/agy:"+stale+"/events")
		if restricted {
			if found || saved.Code != 404 || len(windows) != 1 {
				t.Fatalf("%s: live_only exposed history", client)
			}
		} else if !found || len(windows) != 2 || history.State != node.OutsideStopped || history.Control != nil || saved.Code != 200 {
			t.Fatalf("%s: expected read-only history, got %+v", client, windows)
		}
	}
	if !paired || restricted {
		want := "缺少本机控制通道"
		if restricted {
			want = "未开启外部会话控制"
		}
		if err := n.ControlOutside(ctx, node.ControlRequest{ID: "agy:" + current, Action: "attach"}); err == nil || !strings.Contains(err.Error(), want) {
			t.Fatal("read-only control should fail", err)
		}
	}
	if _, err := os.Stat(filepath.Join(cfg.Node.DataDir, "outside-index.json")); restricted && !os.IsNotExist(err) {
		t.Fatal("live_only created a history index", err)
	}
	hub.Detach(link)
	for _, client := range clients {
		if read(client, events).Code != 404 {
			t.Fatalf("%s: detached window remained readable", client)
		}
	}
}
