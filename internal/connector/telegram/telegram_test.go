package telegram

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"testing"
	"time"

	"github.com/yintamaa/life-agent/internal/store"
	"github.com/yintamaa/life-agent/internal/triage"
)

func TestPollAndReply(t *testing.T) {
	ctx := t.Context()
	tri, _ := triage.New(triage.Config{})
	db, err := store.Open(filepath.Join(t.TempDir(), "hub.db"), tri)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var req struct {
			Offset int
			Chat   string `json:"chat_id"`
			Reply  struct {
				ID int `json:"message_id"`
			} `json:"reply_parameters"`
		}
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
			t.Error(err)
		}
		switch r.URL.Path {
		case "/getUpdates":
			if req.Offset == 0 {
				fmt.Fprintf(w, `{"ok":true,"result":[{"update_id":12,"message":{"message_id":7,"date":%d,"chat":{"id":-2,"title":"Group","type":"group"},"from":{"id":5,"first_name":"Guest"},"caption":"@test!","photo":[{"file_id":"small"},{"file_id":"big"}]}},{"update_id":13,"message":{"message_id":7,"date":%d,"chat":{"id":1,"type":"private","first_name":"DM"},"text":"hi"}}]}`, time.Now().Unix(), time.Now().Unix())
			} else {
				if req.Offset != 14 {
					t.Errorf("offset %d", req.Offset)
				}
				fmt.Fprint(w, `{"ok":true,"result":[]}`)
			}
		case "/sendMessage":
			if req.Chat != "-2" || req.Reply.ID != 7 {
				t.Errorf("reply %+v", req)
			}
			fmt.Fprintf(w, `{"ok":true,"result":{"message_id":8,"date":%d,"chat":{"id":-2,"title":"Group"},"text":"OK"}}`, time.Now().Unix()+1)
		default:
			t.Errorf("unexpected %s", r.URL.Path)
		}
	}))
	defer srv.Close()
	b := New(Config{Username: "test"}, db)
	b.endpoint = srv.URL + "/"
	for range 2 {
		if err := b.poll(ctx, db); err != nil {
			t.Fatal(err)
		}
	}
	c, err := db.GetConversation(ctx, "telegram:-2")
	if err != nil {
		t.Fatal(err)
	}
	m, err := db.MessageTarget(ctx, c, "telegram:-2:7")
	if err != nil || !m.MentionsMe || m.SenderName != "Guest" || len(m.ImageKeys) != 1 || m.ImageKeys[0] != "big" {
		t.Fatalf("%+v %v", m, err)
	}
	dm, err := db.GetConversation(ctx, "telegram:1")
	if err != nil || dm.Title != "DM" {
		t.Fatalf("%+v %v", dm, err)
	}
	if err := b.Send(ctx, "-2", "no"); err == nil {
		t.Fatal("send enabled by default")
	}
	b.cfg.Send = true
	if err := b.Reply(ctx, "-2", "1:7", "no"); err == nil {
		t.Fatal("foreign message")
	}
	if err := b.Reply(ctx, "-2", m.ID, "OK"); err != nil {
		t.Fatal(err)
	}
	msgs, err := db.ListMessages(ctx, c.ID, time.Time{}, 10)
	if err != nil || len(msgs) != 2 || !msgs[1].IsSelf {
		t.Fatalf("%+v %v", msgs, err)
	}
}
