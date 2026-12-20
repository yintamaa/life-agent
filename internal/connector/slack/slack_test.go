package slack

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"sync/atomic"
	"testing"
	"time"

	"github.com/yintamaa/life-agent/internal/store"
	"github.com/yintamaa/life-agent/internal/triage"
	connector "github.com/yintamaa/life-agent/pkg/channel"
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

func TestThrottleDuringHistoryResumesPage(t *testing.T) {
	ctx := t.Context()
	tri, _ := triage.New(triage.Config{})
	db, err := store.Open(filepath.Join(t.TempDir(), "hub.db"), tri)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	now := time.Now().Unix() - 10
	ts := func(i int64) string { return fmt.Sprintf("%d.000001", now+i) }
	if err := db.SetCursor(ctx, "slack", "C1", ts(0)); err != nil {
		t.Fatal(err)
	}
	var calls atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		n := calls.Add(1)
		q := r.URL.Query()
		if q.Get("oldest") != ts(0) {
			t.Errorf("oldest moved early: %s", q.Get("oldest"))
		}
		switch n {
		case 1:
			fmt.Fprintf(w, `{"ok":true,"has_more":true,"messages":[{"type":"message","ts":"%s","text":"recent"}]}`, ts(2))
		case 2, 3:
			if q.Get("latest") != ts(2) {
				t.Error("missing checkpoint")
			}
			if n == 2 {
				w.Header().Set("Retry-After", "600")
				w.WriteHeader(429)
				return
			}
			fmt.Fprintf(w, `{"ok":true,"messages":[{"type":"message","ts":"%s","text":"previous"}]}`, ts(1))
		default:
			t.Error("extra calls")
		}
	}))
	defer srv.Close()
	run := func() error {
		c := New(Config{}, db)
		c.endpoint = srv.URL + "/"
		c.token = "test"
		return c.sync(ctx, db, "C1", "room")
	}
	if err := run(); connector.RetryDelay(fmt.Errorf("history: %w", err), time.Minute) != 10*time.Minute {
		t.Fatal(err)
	}
	if cur, _ := db.Cursor(ctx, "slack", "C1"); cur != ts(0) {
		t.Fatal(cur)
	}
	if err := run(); err != nil {
		t.Fatal(err)
	}
	if cur, _ := db.Cursor(ctx, "slack", "C1"); cur != ts(2) {
		t.Fatal(cur)
	}
	if cur, _ := db.Cursor(ctx, "slack", "page:C1"); cur != "" {
		t.Fatal("stale checkpoint")
	}
	rows, err := db.ListMessages(ctx, "slack:C1", time.Time{}, 20)
	if err != nil || len(rows) != 2 || rows[0].Text != "previous" || rows[1].Text != "recent" || calls.Load() != 3 {
		t.Fatal(rows, err)
	}
}

func TestThreadHistoryAndReplyAfterRestart(t *testing.T) {
	ctx := t.Context()
	tri, _ := triage.New(triage.Config{})
	db, err := store.Open(filepath.Join(t.TempDir(), "hub.db"), tri)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	ts := func(n int64) string { return fmt.Sprintf("%d.000001", n) }
	base := time.Now().Unix() - 15
	var reads atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		q := r.URL.Query()
		switch r.URL.Path {
		case "/conversations.history":
			fmt.Fprintf(w, `{"ok":true,"messages":[{"type":"message","ts":"%s","text":"topic"}]}`, ts(base))
		case "/conversations.replies":
			if q.Get("channel") != "C1" || q.Get("ts") != ts(base) {
				t.Error(q)
			}
			if reads.Add(1) == 1 {
				fmt.Fprintf(w, `{"ok":true,"messages":[{"type":"message","ts":"%s","text":"topic"},{"type":"message","thread_ts":"%s","ts":"%s","text":"prior"}]}`, ts(base), ts(base), ts(base+1))
			} else {
				if q.Get("oldest") != ts(base+1) {
					t.Error(q)
				}
				fmt.Fprintf(w, `{"ok":true,"messages":[{"type":"message","thread_ts":"%s","ts":"%s","text":"new"}]}`, ts(base), ts(base+2))
			}
		case "/chat.postMessage":
			var payload struct {
				Thread string `json:"thread_ts"`
			}
			if err := json.NewDecoder(r.Body).Decode(&payload); err != nil || payload.Thread != ts(base) {
				t.Error(payload, err)
			}
			fmt.Fprintf(w, `{"ok":true,"ts":"%s","message":{"text":"yes"}}`, ts(base+3))
		default:
			t.Error(r.URL.Path)
		}
	}))
	defer srv.Close()
	client := func() *Client {
		c := New(Config{Channels: map[string]string{"C1": "topic"}, Send: true, ThreadLimit: 4}, db)
		c.token, c.endpoint = "test", srv.URL+"/"
		return c
	}
	c := client()
	// Model the first read after enabling tracking. Existing replies are
	// backfilled read; later posts in the same thread are unread.
	if err := db.SetCursor(ctx, "slack", "threads:C1", fmt.Sprintf(`{"Since":%d}`, (base+1)*1000)); err != nil {
		t.Fatal(err)
	}
	if err := c.sync(ctx, db, "C1", "topic"); err != nil {
		t.Fatal(err)
	}
	if err := c.syncThread(ctx, db, "C1"); err != nil {
		t.Fatal(err)
	}
	if err := client().syncThread(ctx, db, "C1"); err != nil {
		t.Fatal(err)
	}
	rooms, err := db.ListConversations(ctx, "all", "slack", time.Time{}, 10)
	if err != nil || len(rooms) != 1 || rooms[0].Unread != 1 {
		t.Fatal(rooms, err)
	}
	conv, err := db.GetConversation(ctx, "slack:C1")
	if err != nil {
		t.Fatal(err)
	}
	msgs, err := db.ListMessages(ctx, conv.ID, time.Time{}, 20)
	if err != nil || len(msgs) != 3 || msgs[2].Text != "new" {
		t.Fatal(msgs, err)
	}
	target, err := db.MessageTarget(ctx, conv, msgs[2].ID)
	if err != nil {
		t.Fatal(err)
	}
	if err := c.Reply(ctx, "C1", target.ID, "yes"); err != nil {
		t.Fatal(err)
	}
}

func TestRunAdaptsToChannelQuota(t *testing.T) {
	ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
	defer cancel()
	tri, _ := triage.New(triage.Config{})
	db, err := store.Open(filepath.Join(t.TempDir(), "hub.db"), tri)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	var calls atomic.Int32
	var deniedAt atomic.Int64
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		// Local HTTP probes can hit the temporary server during the cooldown.
		// Only the connector's authenticated requests count against the quota.
		if r.URL.Path == "/" && r.Header.Get("Authorization") == "" {
			http.NotFound(w, r)
			return
		}
		if r.Header.Get("Authorization") != "Bearer test" {
			t.Error("missing test credential")
		}
		n := calls.Add(1)
		id := r.URL.Query().Get("channel")
		switch n {
		case 1:
			if id != "A" {
				t.Error(id)
			}
		case 2:
			if id != "B" {
				t.Error(id)
			}
			deniedAt.Store(time.Now().UnixNano())
			w.Header().Set("Retry-After", "1")
			w.WriteHeader(429)
			return
		case 3:
			if id != "B" || time.Since(time.Unix(0, deniedAt.Load())) < time.Second {
				t.Error("did not resume limited channel after cooldown")
			}
		case 4:
			if r.URL.Path != "/conversations.replies" || id != "A" {
				t.Error("threads starved by rate limit")
			}
			cancel()
			return
		default:
			t.Error("poll after cancel")
		}
		fmt.Fprint(w, `{"ok":true,"messages":[{"ts":"1700000000.000001","type":"message","text":"hi"}]}`)
	}))
	defer srv.Close()
	c := New(Config{Interval: 10 * time.Millisecond, Channels: map[string]string{"A": "A", "B": "B"}, ThreadLimit: 1}, db)
	c.endpoint, c.token = srv.URL+"/", "test"
	if err := c.Run(ctx, db, connector.NewStatus(c, nil)); err != context.Canceled || calls.Load() != 4 {
		t.Fatal(err, calls.Load())
	}
}
