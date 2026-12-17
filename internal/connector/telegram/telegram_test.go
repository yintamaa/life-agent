package telegram

import (
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/yintamaa/life-agent/internal/store"
	"github.com/yintamaa/life-agent/internal/triage"
	model "github.com/yintamaa/life-agent/pkg/channel"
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

type photoTransport func(*http.Request) (*http.Response, error)

func (f photoTransport) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }

// Exercise both steps of the attachment download with no real request.
func TestPhotoBoundToOriginalChat(t *testing.T) {
	t.Setenv("TEST_PHOTO_TOKEN", "fixture")
	b := New(Config{TokenEnv: "TEST_PHOTO_TOKEN"}, nil)
	old := http.DefaultTransport
	defer func() { http.DefaultTransport = old }()
	count := 0
	redirect := false
	http.DefaultTransport = photoTransport(func(req *http.Request) (*http.Response, error) {
		count++
		if req.URL.Host != "api.telegram.org" || req.URL.Scheme != "https" {
			t.Fatal("wrong provider")
		}
		result := &http.Response{StatusCode: 200, Header: http.Header{}}
		switch req.URL.Path {
		case "/botfixture/getFile":
			var args map[string]string
			if err := json.NewDecoder(req.Body).Decode(&args); err != nil || args["file_id"] != "full" {
				t.Fatal(args, err)
			}
			result.Body = io.NopCloser(strings.NewReader(`{"ok":true,"result":{"file_path":"photos/item.png"}}`))
		case "/file/botfixture/photos/item.png":
			if req.Method != "GET" || req.Header.Get("Authorization") != "" {
				t.Fatal("wrong file request")
			}
			result.Body = io.NopCloser(strings.NewReader("pixels"))
			if redirect {
				result.StatusCode = 302
				result.Header.Set("Location", "https://example.invalid/")
			}
		default:
			t.Fatal("unexpected photo request")
		}
		return result, nil
	})
	m := model.Message{ID: "room:msg", ImageKeys: []string{"full"}}
	if _, err := b.Image(t.Context(), "other", m, 0); err == nil {
		t.Fatal("wrong chat accepted")
	}
	if _, err := b.Image(t.Context(), "room", m, 1); err == nil || count != 0 {
		t.Fatal("wrong index")
	}
	if data, err := b.Image(t.Context(), "room", m, 0); err != nil || string(data) != "pixels" || count != 2 {
		t.Fatal(string(data), err)
	}
	redirect = true
	if _, err := b.Image(t.Context(), "room", m, 0); err == nil || strings.Contains(err.Error(), "fixture") || count != 4 {
		t.Fatal("unexpected redirect")
	}
}
