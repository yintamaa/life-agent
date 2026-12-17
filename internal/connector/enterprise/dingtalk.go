package enterprise

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"strings"
	"sync"
	"time"

	"github.com/gorilla/websocket"
	"github.com/yintamaa/life-agent/internal/connector"
	"github.com/yintamaa/life-agent/internal/model"
)

const robotTopic = "/v1.0/im/bot/messages/get"

type DingTalkConfig struct {
	Enabled     bool   `yaml:"enabled"`
	ClientIDEnv string `yaml:"client_id_env"`
	SecretEnv   string `yaml:"secret_env"`
	Send        bool   `yaml:"send"`
}
type replyTarget struct {
	url     string
	expires int64
}
type DingTalk struct {
	cfg     DingTalkConfig
	sink    connector.Sink
	mu      sync.Mutex
	targets map[string]replyTarget
}

func NewDingTalk(cfg DingTalkConfig, sink connector.Sink) *DingTalk {
	if cfg.ClientIDEnv == "" {
		cfg.ClientIDEnv = "DINGTALK_CLIENT_ID"
	}
	if cfg.SecretEnv == "" {
		cfg.SecretEnv = "DINGTALK_CLIENT_SECRET"
	}
	return &DingTalk{cfg: cfg, sink: sink, targets: map[string]replyTarget{}}
}
func (*DingTalk) ID() string       { return model.PlatformDingTalk }
func (*DingTalk) Platform() string { return model.PlatformDingTalk }
func (*DingTalk) Name() string     { return "钉钉" }
func (b *DingTalk) CanSend() bool  { return b.cfg.Send }

func postDing(ctx context.Context, endpoint string, body any, out any) error {
	data, err := json.Marshal(body)
	if err != nil {
		return err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, endpoint, bytes.NewReader(data))
	if err != nil {
		return errors.New("钉钉请求地址无效")
	}
	req.Header.Set("Content-Type", "application/json")
	resp, err := client.Do(req)
	if err != nil {
		return errors.New("钉钉网络请求失败")
	}
	defer resp.Body.Close()
	if resp.StatusCode != 200 {
		return fmt.Errorf("钉钉 HTTP %d", resp.StatusCode)
	}
	if err := json.NewDecoder(io.LimitReader(resp.Body, 1<<20)).Decode(out); err != nil {
		return errors.New("钉钉响应格式异常")
	}
	return nil
}

func (b *DingTalk) Run(ctx context.Context, sink connector.Sink, st *connector.Status) error {
	id, secret := os.Getenv(b.cfg.ClientIDEnv), os.Getenv(b.cfg.SecretEnv)
	if id == "" || secret == "" {
		return errors.New("请配置钉钉 Client ID 和 Secret 环境变量")
	}
	return reconnect(ctx, st, func() error {
		var reply struct{ Endpoint, Ticket string }
		err := postDing(ctx, "https://api.dingtalk.com/v1.0/gateway/connections/open", map[string]any{
			"clientId": id, "clientSecret": secret, "ua": "life-agent",
			"subscriptions": []map[string]string{{"type": "CALLBACK", "topic": robotTopic}},
		}, &reply)
		if err != nil {
			return err
		}
		u, err := url.Parse(reply.Endpoint)
		if err != nil || u.Scheme != "wss" || u.User != nil || !strings.HasSuffix(u.Hostname(), ".dingtalk.com") || (u.Port() != "" && u.Port() != "443") || reply.Ticket == "" {
			return errors.New("钉钉 Stream 地址异常")
		}
		u.RawQuery = url.Values{"ticket": {reply.Ticket}}.Encode()
		return stream(ctx, u.String(), func(c *websocket.Conn, frames <-chan []byte) error {
			return b.listen(ctx, c, frames, sink, st)
		})
	})
}

type dingFrame struct {
	Type, Data string
	Headers    struct{ Topic, MessageID string }
}
type dingMessage struct {
	ConversationID, ConversationTitle, ConversationType, MsgID, SenderNick, SenderID string
	CreateAt                                                                         int64
	IsInAtList                                                                       bool
	Text                                                                             struct{ Content string }
	SessionWebhook                                                                   string
	SessionWebhookExpiredTime                                                        int64
}

func (b *DingTalk) listen(ctx context.Context, c *websocket.Conn, frames <-chan []byte, sink connector.Sink, st *connector.Status) error {
	st.OK()
	for {
		select {
		case <-ctx.Done():
			return ctx.Err()
		case data, ok := <-frames:
			if !ok {
				return errors.New("钉钉长连接中断")
			}
			var f dingFrame
			if err := json.Unmarshal(data, &f); err != nil {
				return errors.New("钉钉消息格式异常")
			}
			reply := ""
			switch {
			case f.Type == "SYSTEM" && f.Headers.Topic == "disconnect":
				return errors.New("钉钉要求重新连接")
			case f.Type == "SYSTEM" && f.Headers.Topic == "ping":
				reply = f.Data
			case f.Type == "CALLBACK" && f.Headers.Topic == robotTopic:
				var m dingMessage
				if err := json.Unmarshal([]byte(f.Data), &m); err != nil {
					return errors.New("钉钉回调格式异常")
				}
				if err := b.receive(ctx, sink, m); err != nil {
					return err
				}
			default:
				continue
			}
			// Acknowledge only once the message is stored.
			err := write(c, map[string]any{"code": 200, "message": "ok", "data": reply, "headers": map[string]string{"messageId": f.Headers.MessageID, "contentType": "application/json"}})
			if err != nil {
				return err
			}
			st.OK()
		}
	}
}
func (b *DingTalk) receive(ctx context.Context, sink connector.Sink, m dingMessage) error {
	in := incoming{chat: m.ConversationID, title: m.ConversationTitle, sender: m.SenderID, name: m.SenderNick, id: m.MsgID, group: m.ConversationType == "2", text: m.Text.Content, at: m.CreateAt, mention: m.IsInAtList}
	if in.title == "" && !in.group {
		in.title = m.SenderNick
	}
	if err := ingest(ctx, sink, b.ID(), in); err != nil {
		return err
	}
	if b.cfg.Send {
		b.mu.Lock()
		defer b.mu.Unlock()
		for k, v := range b.targets {
			if time.Now().UnixMilli() >= v.expires {
				delete(b.targets, k)
			}
		}
		if validReplyURL(m.SessionWebhook) && m.SessionWebhookExpiredTime > b.targets[in.chat].expires {
			b.targets[in.chat] = replyTarget{url: m.SessionWebhook, expires: m.SessionWebhookExpiredTime}
		}
	}
	return nil
}

// The callback URL carries a short-lived credential. Never accept arbitrary
// URLs, follow redirects, log the address, or persist it to the message DB.
func validReplyURL(raw string) bool {
	u, err := url.Parse(raw)
	return err == nil && u.Scheme == "https" && u.Host == "oapi.dingtalk.com" && u.User == nil && u.Path == "/robot/sendBySession" && u.Query().Get("session") != ""
}
func (b *DingTalk) target(chat string) string {
	b.mu.Lock()
	defer b.mu.Unlock()
	t := b.targets[chat]
	if !b.CanSend() || t.expires <= time.Now().UnixMilli() {
		return ""
	}
	return t.url
}
func (b *DingTalk) CanSendTo(chat string) bool { return b.target(chat) != "" }
func (b *DingTalk) Send(ctx context.Context, chat, text string) error {
	endpoint := b.target(chat)
	if endpoint == "" {
		return connector.ErrSendUnsupported
	}
	var reply struct{ ErrCode *int }
	if err := postDing(ctx, endpoint, map[string]any{"msgtype": "text", "text": map[string]string{"content": text}}, &reply); err != nil {
		return err
	}
	if reply.ErrCode == nil || *reply.ErrCode != 0 {
		return errors.New("钉钉回复失败，请检查会话有效期和应用权限")
	}
	echo(ctx, b.sink, b.ID(), chat, text)
	return nil
}
