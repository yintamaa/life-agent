package api

import (
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/yintamaa/life-agent/internal/extension"
	"github.com/yintamaa/life-agent/internal/work"
	connector "github.com/yintamaa/life-agent/pkg/channel"
)

func TestManageFeishuExtension(t *testing.T) {
	srv, db, _ := setup(t)
	ctx := t.Context()
	dir := t.TempDir()
	manifest := `{"manifest_version":1,"id":"larkx","version":"1","contributes":{"connectors":[{"id":"larkx","name":"飞书（LarkAgentX）","capabilities":["status","archive"]}]}}`
	if err := os.WriteFile(filepath.Join(dir, "persona-extension.json"), []byte(manifest), 0600); err != nil {
		t.Fatal(err)
	}
	plugins, err := extension.Load([]extension.Config{{Managed: true, Dir: dir}}, "", dir)
	if err != nil {
		t.Fatal(err)
	}
	ext := plugins[0]
	if ext.Platform() != connector.PlatformFeishu {
		t.Fatal("wrong platform")
	}
	st := connector.NewStatus(ext, nil)
	m, err := connector.Manage(ctx, ext, st, db, false)
	if err != nil {
		t.Fatal(err)
	}
	defer m.Close()
	srv.Controls[ext.ID()] = m
	srv.Connectors[ext.ID()] = ext
	srv.Statuses[ext.ID()] = st
	for _, src := range []string{"feishu", ext.ID()} {
		conv := connector.Conversation{ID: connector.ConvID(src, "demo"), Source: src, Platform: connector.PlatformFeishu, NativeID: "demo", Kind: connector.KindP2P, Title: "Example"}
		if err := db.UpsertConversation(ctx, conv); err != nil {
			t.Fatal(err)
		}
		msg := connector.Message{ID: connector.ConvID(src, "item"), Source: src, ConversationID: conv.ID, Type: connector.TypeText, Text: "shared sample", SentAt: time.Now()}
		if err := db.IngestMessages(ctx, []connector.Message{msg}); err != nil {
			t.Fatal(err)
		}
	}
	srv.Work = work.New(db)
	srv.Work.Presets = []work.Preset{
		{Name: "unverified", Runtime: "codex", VerifiedOnly: true},
		{Name: "other", Runtime: "claude-code"}, {Name: "local", Runtime: "codex"},
	}
	h := srv.Handler()
	base := "http://127.0.0.1:7789/api/"
	path := base + "connections/" + ext.ID() + "/"
	cmd := base + "conversations/" + ext.ID() + ":demo/commands"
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
	for _, route := range []string{"sources?counts=1", "conversations?view=all", "changes?since=0", "search?q=shared", "search?q=sh"} {
		body := call("GET", base+route, "", 200)
		if strings.Contains(body, `"feishu:demo"`) || strings.Contains(body, `"id":"feishu"`) || !strings.Contains(body, ext.ID()) {
			t.Fatalf("wrong inbox sources for %s: %s", route, body)
		}
	}
	for _, suffix := range []string{"", "/messages"} {
		call("GET", base+"conversations/feishu:demo"+suffix, "", 404)
		call("GET", base+"conversations/"+ext.ID()+":demo"+suffix, "", 200)
	}
	list := call("GET", base+"connections", "", 200)
	if !strings.Contains(list, "LarkAgentX") || strings.Contains(list, `"id":"feishu"`) {
		t.Fatal(list)
	}
	call("POST", base+"connections/feishu/login", "", 404)
	call("POST", base+"connections/feishu/start", "", 404)
	call("GET", base+"conversations/feishu:demo/commands", "", 404)
	if body := call("GET", base+"sources?counts=1", "", 200); strings.Count(body, `"can_start":true`) != 1 {
		t.Fatal("only the managed extension may be started")
	}
	if w := do(h, "GET", base+"sources", "", map[string]string{"X-Forwarded-For": "192.0.2.1"}); strings.Contains(w.Body.String(), "can_start") {
		t.Fatal("unexpected start control on remote page")
	}
	call("POST", path+"login", "", 400)
	call("POST", path+"start", "", 204)
	if body := call("GET", base+"sources", "", 200); strings.Contains(body, "can_start") {
		t.Fatal("running connector still offers start")
	}
	if body := call("GET", cmd, "", 200); !strings.Contains(body, `"default_agent":"local"`) || !strings.Contains(body, `"agent":""`) {
		t.Fatal(body)
	}
	call("POST", cmd, `{"agent":"unknown"}`, 400)
	call("POST", cmd, `{"agent":"unverified"}`, 400)
	call("POST", cmd, `{"agent":"local"}`, 200)
	if body := call("GET", cmd, "", 200); !strings.Contains(body, `"agent":"local"`) || !strings.Contains(body, `"runtime":"codex"`) {
		t.Fatal("command missing")
	}
	call("POST", base+"conversations/"+ext.ID()+":demo/send", `{"text":"test"}`, http.StatusNotImplemented)
	call("POST", cmd, `{"agent":""}`, 200)
	if !strings.Contains(call("GET", cmd, "", 200), `"agent":""`) {
		t.Fatal("commands still enabled")
	}
	call("POST", base+"conversations/feishu:demo/send", `{"text":"test"}`, http.StatusNotImplemented)
	call("POST", path+"refresh", "", 204)
	call("POST", path+"pause", "", 204)
	if m.Running() || st.Snapshot().State != connector.StateDisabled {
		t.Fatal(st.Snapshot())
	}
	restored, err := connector.Manage(ctx, ext, st, db, true)
	if err != nil {
		t.Fatal(err)
	}
	defer restored.Close()
	if restored.Running() {
		t.Fatal("pause lost after restart")
	}
}
