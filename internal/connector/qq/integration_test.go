package qq_test

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/gorilla/websocket"
	"github.com/yintamaa/life-agent/internal/api"
	"github.com/yintamaa/life-agent/internal/connector/qq"
	"github.com/yintamaa/life-agent/internal/store"
	"github.com/yintamaa/life-agent/internal/triage"
	connector "github.com/yintamaa/life-agent/pkg/channel"
)

type imageTransport struct{ t *testing.T }

func (f imageTransport) RoundTrip(r *http.Request) (*http.Response, error) {
	if r.URL.String() != "https://gchat.qpic.cn/test" {
		f.t.Errorf("unexpected URL %q", r.URL)
	}
	return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader("\x89PNG\r\n\x1a\n"))}, nil
}

// Only the provider endpoints are simulated. Exercise the WebSocket, connector,
// database and hub HTTP handlers together without contacting a QQ account.
func TestOneBotHub(t *testing.T) {
	old := http.DefaultTransport
	http.DefaultTransport = imageTransport{t}
	defer func() { http.DefaultTransport = old }()
	sent := make(chan string, 4)
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer demo" {
			t.Error("missing authentication")
			return
		}
		u := websocket.Upgrader{}
		ws, err := u.Upgrade(w, r, nil)
		if err != nil {
			t.Error(err)
			return
		}
		defer ws.Close()
		for {
			var req struct {
				Action, Echo string
				Params       json.RawMessage
			}
			if ws.ReadJSON(&req) != nil {
				return
			}
			data := "{}"
			switch req.Action {
			case "get_login_info":
				data = `{"user_id":10}`
			case "get_group_list":
				data = `[{"group_id":21,"group_name":"demo"}]`
			case "get_friend_list":
				data = `[{"user_id":33,"remark":"peer"}]`
			case "send_msg":
				sent <- string(req.Params)
			case "get_msg":
				if string(req.Params) != `{"message_id":-42}` {
					t.Errorf("wrong image request %s", req.Params)
				}
				data = `{"message_id":-42,"message":[{"type":"image","data":{"url":"https://gchat.qpic.cn/test"}}]}`
			default:
				t.Errorf("unexpected action %s", req.Action)
				return
			}
			if ws.WriteJSON(map[string]any{"status": "ok", "echo": req.Echo, "data": json.RawMessage(data)}) != nil {
				return
			}
			if req.Action == "get_login_info" {
				// A push can follow the login reply before bootstrap finishes.
				_ = ws.WriteMessage(websocket.TextMessage, []byte(`{"post_type":"message","message_type":"group","group_id":21,"self_id":10,"user_id":33,"message_id":-42,"message":[{"type":"at","data":{"qq":"10"}},{"type":"image","data":{"url":"https://gchat.qpic.cn/test"}}]}`))
			}
			if req.Action == "get_friend_list" {
				for _, event := range []string{
					`{"post_type":"message","message_type":"private","user_id":33,"message_id":43,"message":[{"type":"text","data":{"text":"hello"}}]}`,
					`{"post_type":"message_sent","message_type":"private","user_id":10,"target_id":33,"message_id":44,"message":[{"type":"text","data":{"text":"hi"}}]}`,
				} {
					_ = ws.WriteMessage(websocket.TextMessage, []byte(event))
				}
			}
		}
	}))
	defer srv.Close()
	tri, _ := triage.New(triage.Config{})
	db, err := store.Open(filepath.Join(t.TempDir(), "test.db"), tri)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	c := qq.New(qq.Config{WSURL: "ws" + strings.TrimPrefix(srv.URL, "http"), AccessToken: "demo", Send: true})
	st := connector.NewStatus(c, nil)
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	done := make(chan struct{})
	go func() { defer close(done); _ = c.Run(ctx, db, st) }()
	defer func() { cancel(); <-done }()
	for {
		msgs, err := db.ListMessages(ctx, "qq:private:33", time.Time{}, 10)
		if err != nil {
			t.Fatal(err)
		}
		if len(msgs) == 2 && msgs[0].IsSelf != msgs[1].IsSelf {
			break
		}
		if ctx.Err() != nil {
			t.Fatal(st.Snapshot())
		}
		time.Sleep(5 * time.Millisecond)
	}
	h := api.NewServer(db, map[string]connector.Connector{"qq": c}, map[string]*connector.Status{"qq": st}, nil).Handler()
	call := func(method, path, body string, status int) string {
		t.Helper()
		r := httptest.NewRequest(method, "/api/conversations/qq:"+path, strings.NewReader(body))
		w := httptest.NewRecorder()
		h.ServeHTTP(w, r)
		if w.Code != status {
			t.Fatalf("%s: %d %s", path, w.Code, w.Body)
		}
		return w.Body.String()
	}
	body := call("GET", "group:21/messages", "", 200)
	if !strings.Contains(body, `"image_count":1`) || !strings.Contains(body, `"mentions_me":true`) {
		t.Errorf("group: %s", body)
	}
	if !strings.HasPrefix(call("GET", "group:21/messages/qq:-42/images/0", "", 200), "\x89PNG") {
		t.Error("bad image")
	}
	call("POST", "private:33/send", `{"text":"hello","reply_to":"qq:-42"}`, 404)
	call("POST", "private:33/send", `{"text":"hello","reply_to":"qq:43"}`, 204)
	if p := <-sent; !strings.Contains(p, `"user_id":33`) || !strings.Contains(p, `"id":"43"`) {
		t.Error(p)
	}
	call("POST", "group:21/send", `{"text":"ok"}`, 204)
	if p := <-sent; !strings.Contains(p, `"group_id":21`) || strings.Contains(p, "reply") {
		t.Error(p)
	}
}
