package qq

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/gorilla/websocket"
)

func TestReply(t *testing.T) {
	urls := imageURLs([]byte(`[{"type":"text"},{"type":"image","data":{"url":"https://gchat.qpic.cn/demo"}}]`))
	if len(urls) != 1 || urls[0] != "https://gchat.qpic.cn/demo" {
		t.Fatal(urls)
	}
	u := websocket.Upgrader{}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		ws, err := u.Upgrade(w, r, nil)
		if err != nil {
			t.Error(err)
			return
		}
		defer ws.Close()
		var req struct {
			Action, Echo string
			Params       struct {
				Group   int `json:"group_id"`
				Message []segment
			}
		}
		if err := ws.ReadJSON(&req); err != nil {
			t.Error(err)
			return
		}
		p := req.Params.Message
		if req.Action != "send_msg" || req.Params.Group != 12 || len(p) != 2 || p[0].Type != "reply" || p[0].Data["id"] != "42" || p[1].Type != "text" || p[1].Data["text"] != "[CQ:at,qq=all]" {
			t.Error(req)
		}
		_ = ws.WriteJSON(map[string]string{"status": "ok", "echo": req.Echo})
	}))
	defer srv.Close()
	c := New(Config{Send: true})
	conn, _, err := websocket.DefaultDialer.Dial("ws"+strings.TrimPrefix(srv.URL, "http"), nil)
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()
	c.conn = conn
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	go c.readLoop(ctx, conn, nil, nil)
	if err := c.Reply(ctx, "group:12", "42", "[CQ:at,qq=all]"); err != nil {
		t.Fatal(err)
	}
}
