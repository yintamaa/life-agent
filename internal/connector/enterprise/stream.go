// Package enterprise receives messages addressed to enterprise chat bots over
// their official outbound WebSocket channels. Neither protocol needs an inbound
// webhook server. Secrets and temporary reply addresses stay in memory.
package enterprise

import (
	"context"
	"crypto/rand"
	"errors"
	"fmt"
	"net/http"
	"time"

	"github.com/gorilla/websocket"
	connector "github.com/yintamaa/life-agent/pkg/channel"
)

var client = http.Client{
	Timeout:       15 * time.Second,
	CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
}

func reconnect(ctx context.Context, st *connector.Status, session func() error) error {
	delay := time.Second
	for ctx.Err() == nil {
		st.Connecting()
		started := time.Now()
		err := session()
		if ctx.Err() != nil {
			return ctx.Err()
		}
		if err != nil {
			st.Fail(err)
		}
		if time.Since(started) > time.Minute {
			delay = time.Second
		}
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-time.After(delay):
		}
		delay = min(time.Minute, delay*2)
	}
	return ctx.Err()
}

// stream has one reader and one writer. Closing the connection releases the
// reader even when the context was cancelled while a frame was in flight.
func stream(ctx context.Context, endpoint string, serve func(*websocket.Conn, <-chan []byte) error) error {
	conn, _, err := websocket.DefaultDialer.DialContext(ctx, endpoint, nil)
	if err != nil {
		return errors.New("机器人长连接失败，请检查网络和凭据")
	}
	defer conn.Close()
	conn.SetReadLimit(2 << 20)
	done := make(chan struct{})
	defer close(done)
	frames := make(chan []byte, 16)
	go func() {
		defer close(frames)
		for {
			_ = conn.SetReadDeadline(time.Now().Add(100 * time.Second))
			_, data, err := conn.ReadMessage()
			if err != nil {
				return
			}
			select {
			case frames <- data:
			case <-done:
				return
			}
		}
	}()
	return serve(conn, frames)
}

func write(conn *websocket.Conn, data any) error {
	_ = conn.SetWriteDeadline(time.Now().Add(10 * time.Second))
	if err := conn.WriteJSON(data); err != nil {
		return errors.New("机器人长连接写入失败")
	}
	return nil
}

type incoming struct {
	chat, id, title, sender, name, text string
	group, mention                      bool
	at                                  int64
}

func ingest(ctx context.Context, sink connector.Sink, src string, in incoming) error {
	if in.id == "" || in.chat == "" {
		return errors.New("回调缺少消息或会话 ID")
	}
	if in.title == "" {
		in.title = in.chat
	}
	if in.name == "" {
		in.name = in.sender
	}
	c := connector.Conversation{ID: connector.ConvID(src, in.chat), NativeID: in.chat, Source: src, Platform: src, Title: in.title, Kind: connector.KindP2P}
	if in.group {
		c.Kind = connector.KindGroup
	}
	if err := sink.UpsertConversation(ctx, c); err != nil {
		return err
	}
	at := time.Now()
	if in.at > 1e12 {
		at = time.UnixMilli(in.at)
	} else if in.at > 0 {
		at = time.Unix(in.at, 0)
	}
	msg := connector.Message{ID: connector.ConvID(src, in.id), ConversationID: c.ID, Source: src, SenderID: in.sender, SenderName: in.name, Text: in.text, Type: connector.TypeText, SentAt: at, MentionsMe: in.mention}
	if msg.Text == "" {
		msg.Text = "[非文本消息]"
		msg.Type = connector.TypeOther
	}
	if err := sink.IngestMessages(ctx, []connector.Message{msg}); err != nil {
		return fmt.Errorf("保存机器人消息失败: %w", err)
	}
	return nil
}

func echo(ctx context.Context, sink connector.Sink, src, chat, text string) {
	_ = sink.IngestMessages(ctx, []connector.Message{{
		ID: connector.ConvID(src, "sent:"+rand.Text()), ConversationID: connector.ConvID(src, chat), Source: src, IsSelf: true, SenderName: "我", Type: connector.TypeText, Text: text, SentAt: time.Now(),
	}})
}
