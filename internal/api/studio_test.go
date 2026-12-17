package api

import (
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/yintamaa/life-agent/internal/store"
	"github.com/yintamaa/life-agent/internal/work"
)

func TestStudioIngestion(t *testing.T) {
	srv, db, _ := setup(t)
	srv.Work = work.New(db)
	h := srv.Handler()
	ctx := context.Background()
	source := func(body string) string {
		req := httptest.NewRequest("POST", "http://127.0.0.1/api/dev/sources", strings.NewReader(body))
		req.RemoteAddr = "127.0.0.1:10000"
		req.Header.Set("X-Lifeagent-Admin", "1")
		w := httptest.NewRecorder()
		h.ServeHTTP(w, req)
		var v struct{ Secret string }
		if w.Code != 200 || json.Unmarshal(w.Body.Bytes(), &v) != nil {
			t.Fatal(w.Code, w.Body)
		}
		return v.Secret
	}
	key := source(`{"repo":"demo/repo","mode":"notify"}`)
	if key == "" {
		t.Fatal("missing signing key")
	}
	send := func(payload, secret, kind string, code int, want string) {
		t.Helper()
		mac := hmac.New(sha256.New, []byte(secret))
		mac.Write([]byte(payload))
		w := do(h, "POST", "/api/dev/hooks/demo/repo", payload, map[string]string{"X-Hub-Signature-256": "sha256=" + hex.EncodeToString(mac.Sum(nil)), "X-GitHub-Event": kind})
		if w.Code != code || !strings.Contains(w.Body.String(), want) {
			t.Fatal(w.Code, w.Body)
		}
	}
	const ci = `{"action":"completed","repository":{"full_name":"demo/repo"},"workflow_run":{"id":123,"conclusion":"failure","name":"Tests","pull_requests":[{"number":22}]}}`
	send(ci, "wrong", "workflow_run", 403, "")
	send(ci, key, "workflow_run", 200, "true")
	send(ci, key, "workflow_run", 200, "false")
	send(strings.ReplaceAll(ci, "failure", "success"), key, "workflow_run", 200, "true")
	const generic = `{"repo":"demo/repo","kind":"mr","id":"event1","thread":"#22","title":"check","mode":"agent","state":"sent","agent":"dev","run":"fake"}`
	send(strings.ReplaceAll(generic, "demo/repo", "demo/other"), key, "", 400, "")
	send(generic, key, "", 200, "true")
	events, err := db.DevEvents(ctx, false)
	if err != nil || len(events) != 2 {
		t.Fatal(events, err)
	}
	for _, e := range events {
		if e.Mode != "notify" || e.Agent != "" || e.Run != "" || e.State != "notice" || e.Thread != "#22" {
			t.Fatal(e)
		}
	}
	if w := do(h, "GET", "/api/dev", "", nil); w.Code != 200 || strings.Contains(w.Body.String(), key) {
		t.Fatal("secret exposure")
	}
	newKey := source(`{"repo":"demo/repo","mode":"notify","rotate":true,"paused":true}`)
	if key == newKey || newKey == "" {
		t.Fatal("rotation")
	}
	send(generic, key, "", 403, "")
	send(generic, newKey, "", 200, "paused")
}

func TestStudioKnowledgeHTTP(t *testing.T) {
	s, _, _ := setup(t)
	h := s.Handler()
	body := `{"title":"评审","body":"默认先看接口变更","kind":"偏好","state":"active"}`
	if do(h, "POST", "/api/knowledge/save", body, nil).Code != 403 {
		t.Fatal("expected browser header")
	}
	w := do(h, "POST", "/api/knowledge/save", body, map[string]string{"X-Lifeagent-Admin": "1"})
	var k store.Knowledge
	if w.Code != 200 || json.Unmarshal(w.Body.Bytes(), &k) != nil || k.ID == "" {
		t.Fatal(w.Code, w.Body)
	}
	for _, q := range []string{"接口", "接口变更"} {
		w = do(h, "GET", "/api/knowledge?q="+q, "", nil)
		if w.Code != 200 || !strings.Contains(w.Body.String(), k.ID) {
			t.Fatal(w.Code, w.Body)
		}
	}
}

func TestStudioGitPoll(t *testing.T) {
	srv, db, _ := setup(t)
	ctx := context.Background()
	d := store.DevSource{Repo: "example/test", Mode: "notify"}
	if _, err := db.SaveDevSource(ctx, d, false); err != nil {
		t.Fatal(err)
	}
	d.Watermark = 1700000000000
	sample := func(_ context.Context, path string, v any) error {
		if strings.Contains(path, "/actions/runs") {
			return json.Unmarshal([]byte(`{"workflow_runs":[{"id":991,"run_attempt":1,"name":"unit","updated_at":"2026-01-13T08:01:00Z","conclusion":"failure","pull_requests":[{"number":11}]}]}`), v)
		}
		return json.Unmarshal([]byte(`[{"id":"a","type":"PullRequestEvent","created_at":"2026-01-13T08:00:00Z","payload":{"action":"opened","pull_request":{"number":11,"title":"review"}}},{"id":"old","type":"PullRequestEvent","created_at":"2020-01-12T12:00:00Z","payload":{"action":"opened","pull_request":{"number":10,"title":"old"}}}]`), v)
	}
	for range 2 {
		if err := srv.readGitEvents(ctx, d, sample); err != nil {
			t.Fatal(err)
		}
	}
	events, err := db.DevEvents(ctx, false)
	if err != nil || len(events) != 2 || events[0].Thread != "#11" || events[1].Thread != "#11" {
		t.Fatal(events, err)
	}
}
