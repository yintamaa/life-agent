package api

import (
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/yintamaa/life-agent/internal/connector"
	"github.com/yintamaa/life-agent/internal/connector/feishu"
	"github.com/yintamaa/life-agent/internal/model"
	"github.com/yintamaa/life-agent/internal/work"
)

func TestManageFeishu(t *testing.T) {
	srv, db, _ := setup(t)
	ctx := t.Context()
	dir := t.TempDir()
	script := filepath.Join(dir, "lark")
	// Never use the installed CLI or network. Reject requests for any write scope.
	if err := os.WriteFile(script, []byte(`#!/bin/sh
case "$*" in
 *send_as_user*) exit 12 ;;
 "auth login --scope "*)
 echo '{"device_code":"private-test","verification_url":"https://accounts.feishu.cn/example"}' ;;
 "auth qrcode https://accounts.feishu.cn/example --output login.png") printf '\211PNG\r\n\032\n' > login.png ;;
 "auth login --device-code private-test --json") echo '{"ok":true}' ;;
 "auth status --json") echo '{"identities":{"user":{"available":true,"openId":"test-id","userName":"Demo","scope":"im:message:readonly"}}}' ;;
 "im +chat-list "*) echo '{"ok":true,"data":{"chats":[{"chat_id":"demo","name":"Test","chat_mode":"group"}]}}' ;;
 "api GET /open-apis/im/v1/messages "*)
 if [ -f "$0.msg" ]; then cat "$0.msg"; else echo '{"ok":true,"data":{"items":[]}}'; fi ;;
 *) exit 2 ;;
esac
`), 0700); err != nil {
		t.Fatal(err)
	}
	cli := feishu.New(feishu.Config{Enabled: true, Send: true, CLIPath: script, PollInterval: 100 * time.Millisecond})
	defer cli.CancelLogin()
	st := connector.NewStatus(cli, nil)
	m, err := connector.Manage(ctx, cli, st, db, false)
	if err != nil {
		t.Fatal(err)
	}
	defer m.Close()
	srv.Controls[cli.ID()] = m
	srv.Connectors[cli.ID()] = cli
	srv.Statuses[cli.ID()] = st
	srv.Work = work.New(db)
	srv.Work.Presets = []work.Preset{{Name: "local"}}
	h := srv.Handler()
	base := "http://127.0.0.1:7789/api/"
	path := base + "connections/feishu/"
	cmd := base + "conversations/feishu:demo/commands"
	hdr := map[string]string{"X-Lifeagent-Admin": "1"}
	for _, headers := range []map[string]string{nil, {"X-Lifeagent-Admin": "1", "Origin": "https://example.com"}, {"X-Lifeagent-Admin": "1", "X-Forwarded-For": "192.0.2.1"}} {
		if w := do(h, "POST", path+"start", "", headers); w.Code != 403 {
			t.Fatal(w.Code)
		}
	}
	if w := do(h, "GET", "http://example.org/api/connections", "", hdr); w.Code != 403 {
		t.Fatal(w.Code)
	}
	call := func(method, url, body string, want int) string {
		t.Helper()
		w := do(h, method, url, body, hdr)
		if w.Code != want {
			t.Fatalf("%s got %d: %s", url, w.Code, w.Body.String())
		}
		return w.Body.String()
	}
	wait := func(fn func() bool) {
		t.Helper()
		for end := time.Now().Add(10 * time.Second); time.Now().Before(end); time.Sleep(15 * time.Millisecond) {
			if fn() {
				return
			}
		}
		t.Fatal("deadline", st.Snapshot())
	}
	prompt := call("POST", path+"login", "", 200)
	if strings.Contains(prompt, "private-test") || !strings.Contains(prompt, "iVBOR") {
		t.Fatal("invalid prompt")
	}
	wait(func() bool { return cli.LoginState() == "authorized" })
	call("POST", path+"start", "", 204)
	wait(func() bool { return st.Snapshot().State == model.StateOK })
	list := call("GET", base+"connections", "", 200)
	if !strings.Contains(list, "Demo") || strings.Contains(list, "test-id") || cli.CanSend() {
		t.Fatal(list)
	}
	call("POST", path+"login", "", 409)
	call("POST", cmd, `{"agent":"unknown"}`, 400)
	call("POST", cmd, `{"agent":"local"}`, 200)
	if !strings.Contains(call("GET", cmd, "", 200), `"agent":"local"`) {
		t.Fatal("command missing")
	}
	msg := fmt.Sprintf(`{"ok":true,"data":{"items":[{"message_id":"om_new","msg_type":"text","create_time":"%d","sender":{"id":"test-id","sender_type":"user"},"body":{"content":"{\"text\":\"/ai test\"}"}}]}}`, time.Now().Add(50*time.Millisecond).UnixMilli())
	time.Sleep(55 * time.Millisecond)
	if err = os.WriteFile(script+".msg", []byte(msg), 0600); err != nil {
		t.Fatal(err)
	}
	wait(func() bool {
		runs, _ := db.WorkflowRuns(ctx, false)
		return len(runs) == 1 && runs[0].State == "waiting" && runs[0].Instruction == "test"
	})
	call("POST", cmd, `{"agent":""}`, 200)
	call("POST", base+"conversations/feishu:demo/send", `{"text":"test"}`, http.StatusNotImplemented)
	call("POST", path+"refresh", "", 204)
	call("POST", path+"pause", "", 204)
	if m.Running() || st.Snapshot().State != model.StateDisabled {
		t.Fatal(st.Snapshot())
	}
	restored, err := connector.Manage(ctx, cli, st, db, true)
	if err != nil {
		t.Fatal(err)
	}
	defer restored.Close()
	if restored.Running() {
		t.Fatal("pause lost after restart")
	}
}
