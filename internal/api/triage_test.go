package api

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/yintamaa/life-agent/internal/extension"
	"github.com/yintamaa/life-agent/internal/store"
	"github.com/yintamaa/life-agent/internal/triage"
	model "github.com/yintamaa/life-agent/pkg/channel"
	"github.com/yintamaa/life-agent/pkg/priority"
)

func TestInboxTriage(t *testing.T) {
	srv, st, _ := setup(t)
	ctx := context.Background()
	id := extension.LarkxSource + ":group"
	if err := st.UpsertConversation(ctx, model.Conversation{ID: id, Source: extension.LarkxSource, Platform: "feishu", Kind: "group", Title: "private-title"}); err != nil {
		t.Fatal(err)
	}
	ingest := func(key string) {
		if err := st.IngestMessages(ctx, []model.Message{{ID: key, ConversationID: id, Source: extension.LarkxSource, SenderName: "private-name", Text: "能确认一下吗", Type: "text", SentAt: time.Now()}}); err != nil {
			t.Fatal(err)
		}
	}
	ingest("one")
	calls := 0
	srv.inbox.classify = func(_ context.Context, _ string, in []triage.Input) (map[int]triage.Result, error) {
		calls++
		if len(in) != 1 || len(in[0].Lines) != 1 || in[0].Tier != "fyi" || in[0].Lines[0].Text != "能确认一下吗" {
			t.Fatal(in)
		}
		return map[int]triage.Result{1: {Index: 1, Tier: "action", Reason: "需要确认", Actions: []priority.Suggestion{{Line: 1, Quote: "能确认一下吗"}}}}, nil
	}
	srv.triageOnce(ctx)
	if calls != 0 {
		t.Fatal("enabled without consent")
	}
	h := srv.Handler()
	toggle := func(on, host string) int {
		req := httptest.NewRequest("POST", "/api/triage", strings.NewReader(`{"enabled":`+on+"}"))
		req.Host = host
		req.RemoteAddr = "127.0.0.1:1234"
		req.Header.Set("X-Lifeagent-Admin", "1")
		w := httptest.NewRecorder()
		h.ServeHTTP(w, req)
		return w.Code
	}
	if toggle("true", "remote.example") != http.StatusForbidden || toggle("true", "localhost") != 200 {
		t.Fatal("local management gate")
	}
	srv.triageOnce(ctx)
	srv.triageOnce(ctx)
	c, err := st.ConversationDetail(ctx, id)
	if err != nil || calls != 1 || !c.NeedsAttention || c.TriageMode != "ai" || c.Unread != 1 {
		t.Fatal(c, err, calls)
	}
	items, err := st.Priorities(ctx, time.Now())
	if err != nil || len(items) != 1 {
		t.Fatal(items, err)
	}
	body, err := json.Marshal(map[string]any{"id": items[0].ID, "revision": items[0].Revision, "state": "done"})
	if err != nil {
		t.Fatal(err)
	}
	if response := do(h, "POST", "http://localhost/api/priorities", string(body), map[string]string{"X-Lifeagent-Admin": "1"}); response.Code != 204 {
		t.Fatal(response)
	}
	ingest("two")
	for _, body := range []string{`{"model":"fast"}`, `{"enabled":false}`} {
		started, done := make(chan struct{}), make(chan struct{})
		srv.inbox.classify = func(ctx context.Context, _ string, _ []triage.Input) (map[int]triage.Result, error) {
			close(started)
			<-ctx.Done()
			return map[int]triage.Result{1: {Tier: "noise", Reason: "过期结果"}}, nil
		}
		go func() { srv.triageOnce(ctx); close(done) }()
		select {
		case <-started:
		case <-time.After(3 * time.Second):
			t.Fatal("not started")
		}
		if w := do(h, "POST", "http://localhost/api/triage", body, map[string]string{"X-Lifeagent-Admin": "1"}); w.Code != 200 {
			t.Fatal(body, w.Code)
		}
		select {
		case <-done:
		case <-time.After(3 * time.Second):
			t.Fatal("cancel failed")
		}
	}
	c, err = st.ConversationDetail(ctx, id)
	if err != nil || !c.NeedsAttention || c.TriageMode == "ai" {
		t.Fatal(c, err)
	}
}

func TestTriageModelPreference(t *testing.T) {
	ctx := t.Context()
	path := filepath.Join(t.TempDir(), "triage.db")
	engine, _ := triage.New(triage.Config{})
	open := func() *Server {
		st, err := store.Open(path, engine)
		if err != nil {
			t.Fatal(err)
		}
		srv := NewServer(st, nil, nil, nil)
		srv.inbox.defaultModel = "node-default"
		return srv
	}
	srv := open()
	h := srv.Handler()
	request := func(body string, want int) triagePreferences {
		t.Helper()
		method := "POST"
		if body == "" {
			method = "GET"
		}
		w := do(h, method, "http://localhost/api/triage", body, map[string]string{"X-Lifeagent-Admin": "1"})
		if w.Code != want {
			t.Fatalf("%s: %d %s", body, w.Code, w.Body.String())
		}
		var prefs triagePreferences
		if want == 200 {
			if err := json.Unmarshal(w.Body.Bytes(), &prefs); err != nil {
				t.Fatal(err)
			}
		}
		return prefs
	}
	if err := srv.Store.SetCursor(ctx, "inbox", "ai", "yes"); err != nil {
		t.Fatal(err)
	}
	if !request("", 200).Enabled {
		t.Fatal("lost legacy opt-in")
	}
	request(`{"enabled":false}`, 200)
	if p := request(`{"model":"  custom-1  "}`, 200); p.Enabled || p.Model != "custom-1" {
		t.Fatal(p)
	}
	request(`{"model":"--unsafe"}`, 400)
	request(`{"model":"bad id"}`, 400)
	request(`{"enabled":true}`, 400)
	srv.Store.Close()
	srv = open()
	defer srv.Store.Close()
	h = srv.Handler()
	if p := request("", 200); p.Enabled || p.Model != "custom-1" {
		t.Fatal(p)
	}
	var models []string
	srv.inbox.classify = func(_ context.Context, modelID string, _ []triage.Input) (map[int]triage.Result, error) {
		models = append(models, modelID)
		return map[int]triage.Result{1: {Tier: "fyi", Reason: "仅需知悉"}}, nil
	}
	id := extension.LarkxSource + ":example"
	if err := srv.Store.UpsertConversation(ctx, model.Conversation{ID: id, Source: extension.LarkxSource, Platform: "feishu", Kind: "group"}); err != nil {
		t.Fatal(err)
	}
	add := func(key string) {
		if err := srv.Store.IngestMessages(ctx, []model.Message{{ID: key, ConversationID: id, Source: extension.LarkxSource, Text: "测试", Type: "text", SentAt: time.Now()}}); err != nil {
			t.Fatal(err)
		}
	}
	add("a")
	srv.triageOnce(ctx)
	if len(models) != 0 {
		t.Fatal("model selection enabled triage")
	}
	request(`{"enabled":true}`, 200)
	srv.triageOnce(ctx)
	add("b")
	request(`{"model":""}`, 200)
	srv.triageOnce(ctx)
	if strings.Join(models, ",") != "custom-1,node-default" {
		t.Fatal(models)
	}
	request(`{"model":"custom-2"}`, 200)
	if p := request(`{"enabled":false}`, 200); p.Enabled || p.Model != "custom-2" {
		t.Fatal(p)
	}
	if w := do(h, "GET", "http://localhost/api/triage/models", "", nil); w.Code != 403 {
		t.Fatal("unrestricted catalog")
	}
}
