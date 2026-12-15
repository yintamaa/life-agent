package api

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/yintamaa/life-agent/internal/extension"
	"github.com/yintamaa/life-agent/internal/model"
	"github.com/yintamaa/life-agent/internal/triage"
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
	srv.inbox.classify = func(_ context.Context, in []triage.Input) (map[int]triage.Result, error) {
		calls++
		if len(in) != 1 || len(in[0].Lines) != 1 || in[0].Tier != "fyi" || in[0].Lines[0].Text != "能确认一下吗" {
			t.Fatal(in)
		}
		return map[int]triage.Result{1: {Index: 1, Tier: "action", Reason: "需要确认"}}, nil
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
	ingest("two")
	started, done := make(chan struct{}), make(chan struct{})
	srv.inbox.classify = func(ctx context.Context, _ []triage.Input) (map[int]triage.Result, error) {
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
	if toggle("false", "localhost") != 200 {
		t.Fatal("disable")
	}
	select {
	case <-done:
	case <-time.After(3 * time.Second):
		t.Fatal("cancel failed")
	}
	c, err = st.ConversationDetail(ctx, id)
	if err != nil || !c.NeedsAttention || c.TriageMode == "ai" {
		t.Fatal(c, err)
	}
}
