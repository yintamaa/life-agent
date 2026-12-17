package enterprise

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/gorilla/websocket"
	"github.com/yintamaa/life-agent/internal/store"
	"github.com/yintamaa/life-agent/internal/triage"
	connector "github.com/yintamaa/life-agent/pkg/channel"
)

func testDB(t *testing.T) *store.Store {
	t.Helper()
	tri, _ := triage.New(triage.Config{})
	db, err := store.Open(filepath.Join(t.TempDir(), "hub.db"), tri)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { db.Close() })
	return db
}

func testSocket(t *testing.T, handler func(*websocket.Conn) error) string {
	t.Helper()
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		up := websocket.Upgrader{}
		conn, err := up.Upgrade(w, r, nil)
		if err != nil {
			t.Error(err)
			return
		}
		defer conn.Close()
		_ = conn.SetReadDeadline(time.Now().Add(5 * time.Second))
		if err := handler(conn); err != nil {
			t.Error(err)
		}
	}))
	t.Cleanup(srv.Close)
	return "ws" + strings.TrimPrefix(srv.URL, "http")
}

func TestWeComBot(t *testing.T) {
	db := testDB(t)
	t.Setenv("WECOM_BOT_ID", "example")
	t.Setenv("WECOM_BOT_SECRET", "test")
	b := NewWeCom(WeComConfig{Send: true}, db)
	if b.CanSend() {
		t.Fatal("not online")
	}
	b.endpoint = testSocket(t, func(c *websocket.Conn) error {
		var req struct {
			Cmd     string
			Headers map[string]string
			Body    map[string]any
		}
		for _, cmd := range []string{"aibot_subscribe", "aibot_send_msg"} {
			if err := c.ReadJSON(&req); err != nil {
				return err
			}
			if req.Cmd != cmd {
				return fmt.Errorf("command %s", req.Cmd)
			}
			if cmd == "aibot_subscribe" && req.Body["bot_id"] != "example" {
				return errors.New("bad auth")
			}
			if cmd == "aibot_send_msg" && (req.Body["chatid"] != "room" || req.Body["msgtype"] != "markdown") {
				return errors.New("bad send")
			}
			if err := c.WriteJSON(map[string]any{"headers": req.Headers, "errcode": 0}); err != nil {
				return err
			}
			if cmd == "aibot_subscribe" {
				if err := c.WriteJSON(map[string]any{"cmd": "aibot_msg_callback", "body": map[string]any{
					"msgid": "msg", "chatid": "room", "chattype": "group", "create_time": time.Now().Unix(), "from": map[string]string{"userid": "guest"}, "msgtype": "text", "text": map[string]string{"content": "hello"},
				}}); err != nil {
					return err
				}
			}
		}
		_, _, _ = c.ReadMessage()
		return nil
	})
	ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
	defer cancel()
	done := make(chan error, 1)
	go func() { done <- b.Run(ctx, db, connector.NewStatus(b, nil)) }()
	for {
		row, err := db.ConversationDetail(ctx, "wecom:room")
		if err == nil && row.LastPreview == "hello" && row.Mentions == 1 {
			break
		}
		if ctx.Err() != nil {
			t.Fatalf("missing callback %v", err)
		}
		time.Sleep(5 * time.Millisecond)
	}
	if err := b.Send(ctx, "room", "ok"); err != nil {
		t.Fatal(err)
	}
	cancel()
	if err := <-done; !errors.Is(err, context.Canceled) || b.CanSend() {
		t.Fatal(err)
	}
	msgs, err := db.ListMessages(t.Context(), "wecom:room", time.Time{}, 10)
	if err != nil || len(msgs) != 2 || !msgs[1].IsSelf {
		t.Fatalf("%+v %v", msgs, err)
	}
}

type roundTrip func(*http.Request) (*http.Response, error)

func (rt roundTrip) RoundTrip(r *http.Request) (*http.Response, error) { return rt(r) }

func TestDingTalkStream(t *testing.T) {
	db := testDB(t)
	b := NewDingTalk(DingTalkConfig{Send: true}, db)
	now := time.Now()
	url := "https://oapi.dingtalk.com/robot/sendBySession?session=example"
	endpoint := testSocket(t, func(c *websocket.Conn) error {
		payload, _ := json.Marshal(map[string]any{"msgId": "one", "conversationId": "dm", "senderNick": "guest", "conversationType": "1", "senderId": "sender", "createAt": now.UnixMilli(), "text": map[string]string{"content": "hi"}, "sessionWebhook": url, "sessionWebhookExpiredTime": now.Add(time.Minute).UnixMilli()})
		for _, msg := range []dingFrame{{Type: "SYSTEM", Data: "ping-data"}, {Type: "CALLBACK", Data: string(payload)}} {
			topic := "ping"
			if msg.Type == "CALLBACK" {
				topic = robotTopic
			}
			if err := c.WriteJSON(map[string]any{"type": msg.Type, "headers": map[string]string{"topic": topic, "messageId": "id"}, "data": msg.Data}); err != nil {
				return err
			}
			var ack struct {
				Headers map[string]string
				Code    int
				Data    string
			}
			if err := c.ReadJSON(&ack); err != nil {
				return err
			}
			if ack.Code != 200 || ack.Headers["messageId"] != "id" || msg.Type == "SYSTEM" && ack.Data != "ping-data" {
				return fmt.Errorf("ack %+v", ack)
			}
		}
		return nil
	})
	ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
	defer cancel()
	err := stream(ctx, endpoint, func(c *websocket.Conn, frames <-chan []byte) error {
		return b.listen(ctx, c, frames, db, connector.NewStatus(b, nil))
	})
	if err == nil || !strings.Contains(err.Error(), "中断") {
		t.Fatal(err)
	}
	if !b.CanSendTo("dm") || b.CanSendTo("other") {
		t.Fatal("wrong session")
	}
	original := client.Transport
	defer func() { client.Transport = original }()
	client.Transport = roundTrip(func(r *http.Request) (*http.Response, error) {
		if r.URL.String() != url || r.Method != "POST" {
			t.Error("wrong request")
		}
		return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(`{"errcode":0}`))}, nil
	})
	if err := b.Send(ctx, "dm", "done"); err != nil {
		t.Fatal(err)
	}
	rows, err := db.ListMessages(ctx, "dingtalk:dm", time.Time{}, 10)
	if err != nil || len(rows) != 2 || rows[0].Text != "hi" || !rows[1].IsSelf {
		t.Fatalf("%+v %v", rows, err)
	}
	b.targets["dm"] = replyTarget{url: url, expires: now.Add(-time.Minute).UnixMilli()}
	if err := b.Send(ctx, "dm", "no"); !errors.Is(err, connector.ErrSendUnsupported) {
		t.Fatal(err)
	}
	for _, s := range []string{"http://oapi.dingtalk.com/robot/sendBySession?session=no", "https://example.org/robot/sendBySession?session=no", "https://oapi.dingtalk.com/other?session=x"} {
		if validReplyURL(s) {
			t.Fatal("untrusted endpoint accepted")
		}
	}
}
