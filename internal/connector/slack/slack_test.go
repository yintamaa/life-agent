package slack

import (
	"encoding/json"
	"fmt"
	"github.com/yintamaa/life-agent/internal/store"
	"github.com/yintamaa/life-agent/internal/triage"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"testing"
	"time"
)

func TestIncrementalAndThread(t *testing.T) {
	ctx := t.Context()
	tri, _ := triage.New(triage.Config{})
	db, err := store.Open(filepath.Join(t.TempDir(), "hub.db"), tri)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	n := time.Now().Unix() - 5
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer test" {
			t.Error("bad header")
		}
		if r.URL.Path == "/chat.postMessage" {
			var body map[string]any
			json.NewDecoder(r.Body).Decode(&body)
			if body["thread_ts"] != fmt.Sprint(n+1, ".000001") || body["channel"] != "D1" {
				t.Errorf("%v", body)
			}
			fmt.Fprintf(w, `{"ok":true,"ts":"%d.000001","message":{"text":"yes"}}`, n+3)
			return
		}
		q := r.URL.Query()
		if q.Get("channel") != "D1" {
			t.Error(q)
		}
		ts, more := n, false
		if q.Get("oldest") != "" {
			if q.Get("oldest") != fmt.Sprint(n, ".000001") {
				t.Error(q)
			}
			ts, more = n+2, true
			if q.Get("latest") != "" {
				ts, more = n+1, false
			}
		}
		fmt.Fprintf(w, `{"ok":true,"has_more":%t,"messages":[{"type":"message","ts":"%d.000001","text":"hi <@me>","user":"U"}]}`, more, ts)
	}))
	defer srv.Close()
	c := New(Config{Channels: map[string]string{"D1": "test"}, SelfUserID: "me"}, db)
	c.token = "test"
	c.endpoint = srv.URL + "/"
	for range 2 {
		if err := c.sync(ctx, db, "D1", "test"); err != nil {
			t.Fatal(err)
		}
	}
	rows, err := db.ListConversations(ctx, "p2p", "slack", time.Time{}, 5)
	if err != nil || len(rows) != 1 || rows[0].Unread != 2 || rows[0].Mentions != 2 {
		t.Fatalf("%+v %v", rows, err)
	}
	if cur, _ := db.Cursor(ctx, c.ID(), "D1"); cur != fmt.Sprint(n+2, ".000001") {
		t.Fatal(cur)
	}
	if c.CanSend() {
		t.Fatal("send enabled")
	}
	c.cfg.Send = true
	if err := c.Send(ctx, "other", "no"); err == nil {
		t.Fatal("foreign chat")
	}
	if err := c.Reply(ctx, "D1", fmt.Sprint("D1:", n+1, ".000001"), "yes"); err != nil {
		t.Fatal(err)
	}
	msgs, err := db.ListMessages(ctx, rows[0].ID, time.Time{}, 10)
	if err != nil || len(msgs) != 4 || !msgs[3].IsSelf {
		t.Fatalf("%+v %v", msgs, err)
	}
}
