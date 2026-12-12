package enterprise

import (
	"context"
	"crypto/rand"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"sync/atomic"
	"time"

	"github.com/gorilla/websocket"
	"github.com/yintamaa/life-agent/internal/connector"
	"github.com/yintamaa/life-agent/internal/model"
)

type WeComConfig struct {
	Enabled   bool   `yaml:"enabled"`
	BotIDEnv  string `yaml:"bot_id_env"`
	SecretEnv string `yaml:"secret_env"`
	Send      bool   `yaml:"send"`
}

type WeCom struct {
	cfg      WeComConfig
	endpoint string
	online   atomic.Bool
	out      chan sendRequest
	sink     connector.Sink
}

type sendRequest struct {
	ctx        context.Context
	chat, text string
	result     chan error
}

func NewWeCom(cfg WeComConfig, sink connector.Sink) *WeCom {
	if cfg.BotIDEnv == "" {
		cfg.BotIDEnv = "WECOM_BOT_ID"
	}
	if cfg.SecretEnv == "" {
		cfg.SecretEnv = "WECOM_BOT_SECRET"
	}
	return &WeCom{cfg: cfg, endpoint: "wss://openws.work.weixin.qq.com", sink: sink, out: make(chan sendRequest)}
}

func (*WeCom) ID() string       { return model.PlatformWeCom }
func (*WeCom) Platform() string { return model.PlatformWeCom }
func (*WeCom) Name() string     { return "企业微信" }
func (b *WeCom) CanSend() bool  { return b.cfg.Send && b.online.Load() }

func (b *WeCom) Run(ctx context.Context, sink connector.Sink, st *connector.Status) error {
	id, secret := os.Getenv(b.cfg.BotIDEnv), os.Getenv(b.cfg.SecretEnv)
	if id == "" || secret == "" {
		return errors.New("请配置企业微信机器人 ID 和 Secret 环境变量")
	}
	return reconnect(ctx, st, func() error {
		return stream(ctx, b.endpoint, func(conn *websocket.Conn, frames <-chan []byte) error {
			return b.listen(ctx, conn, frames, sink, st, id, secret)
		})
	})
}

func weFrame(cmd, req string, body any) map[string]any {
	f := map[string]any{"cmd": cmd, "headers": map[string]string{"req_id": req}}
	if body != nil {
		f["body"] = body
	}
	return f
}

type weCallback struct {
	Cmd     string
	Headers struct {
		Req string `json:"req_id"`
	}
	ErrCode *int
	Body    struct {
		MsgID, ChatID, ChatType, MsgType string
		At                               int64 `json:"create_time"`
		From                             struct{ UserID string }
		Text                             struct{ Content string }
		Voice                            struct{ Content string }
		Event                            struct {
			EventType string `json:"eventtype"`
		}
	}
}

func (b *WeCom) listen(ctx context.Context, conn *websocket.Conn, frames <-chan []byte, sink connector.Sink, st *connector.Status, id, secret string) error {
	auth := "aibot_subscribe_" + rand.Text()
	if err := write(conn, weFrame("aibot_subscribe", auth, map[string]string{"bot_id": id, "secret": secret})); err != nil {
		return err
	}
	pending := map[string]sendRequest{}
	defer func() {
		b.online.Store(false)
		for _, r := range pending {
			r.result <- errors.New("连接中断，发送状态未知")
		}
	}()
	heartbeat := time.NewTicker(30 * time.Second)
	defer heartbeat.Stop()
	var ping string
	for {
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-heartbeat.C:
			if !b.online.Load() || ping != "" {
				return errors.New("企业微信认证或心跳超时")
			}
			ping = "ping_" + rand.Text()
			if err := write(conn, weFrame("ping", ping, nil)); err != nil {
				return err
			}
			for key, r := range pending {
				if r.ctx.Err() != nil {
					delete(pending, key)
				}
			}
		case req := <-b.out:
			if req.ctx.Err() != nil || !b.CanSend() {
				req.result <- connector.ErrSendUnsupported
				continue
			}
			key := "aibot_send_msg_" + rand.Text()
			pending[key] = req
			if err := write(conn, weFrame("aibot_send_msg", key, map[string]any{"chatid": req.chat, "msgtype": "markdown", "markdown": map[string]string{"content": req.text}})); err != nil {
				return err
			}
		case data, ok := <-frames:
			if !ok {
				return errors.New("企业微信连接中断")
			}
			var f weCallback
			if err := json.Unmarshal(data, &f); err != nil {
				return errors.New("企业微信消息格式异常")
			}
			key := f.Headers.Req
			if f.ErrCode != nil && key != "" {
				var ack error
				if *f.ErrCode != 0 {
					ack = fmt.Errorf("企业微信错误码 %d", *f.ErrCode)
				}
				switch {
				case key == auth:
					if ack != nil {
						return ack
					}
					b.online.Store(true)
					st.OK()
				case key == ping:
					if ack != nil {
						return ack
					}
					ping = ""
					st.OK()
				case pending[key].result != nil:
					pending[key].result <- ack
					delete(pending, key)
				}
				continue
			}
			if !b.online.Load() {
				continue
			}
			body := f.Body
			if f.Cmd == "aibot_event_callback" && body.Event.EventType == "disconnected_event" {
				return errors.New("企业微信机器人已断开")
			}
			if f.Cmd != "aibot_msg_callback" {
				continue
			}
			in := incoming{chat: body.From.UserID, sender: body.From.UserID, id: body.MsgID, at: body.At, text: body.Text.Content}
			if body.ChatType == "group" {
				in.chat, in.group, in.mention = body.ChatID, true, true
			}
			if body.MsgType == "voice" {
				in.text = body.Voice.Content
			}
			if err := ingest(ctx, sink, b.ID(), in); err != nil {
				return err
			}
		}
	}
}

func (b *WeCom) Send(ctx context.Context, chat, text string) error {
	if !b.CanSend() {
		return connector.ErrSendUnsupported
	}
	ctx, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()
	r := sendRequest{ctx: ctx, chat: chat, text: text, result: make(chan error, 1)}
	select {
	case <-ctx.Done():
		return ctx.Err()
	case b.out <- r:
	}
	select {
	case <-ctx.Done():
		return errors.New("企业微信回执超时，发送状态未知")
	case err := <-r.result:
		if err == nil {
			echo(ctx, b.sink, b.ID(), chat, text)
		}
		return err
	}
}
