// Package telegram receives new messages visible to a dedicated Telegram bot.
package telegram

import (
	"context"
	"errors"
	"fmt"
	"os"
	"strconv"
	"strings"
	"time"

	"github.com/yintamaa/life-agent/internal/connector/internal/botapi"
	connector "github.com/yintamaa/life-agent/pkg/channel"
)

type Config struct {
	Enabled    bool   `yaml:"enabled"`
	TokenEnv   string `yaml:"token_env"`
	Send       bool   `yaml:"send"`
	SelfUserID int64  `yaml:"self_user_id"`
	Username   string `yaml:"username"` // optional @name for mention detection
}
type Bot struct {
	cfg      Config
	endpoint string
	sink     connector.Sink
}

func New(cfg Config, sink connector.Sink) *Bot {
	if cfg.TokenEnv == "" {
		cfg.TokenEnv = "TELEGRAM_BOT_TOKEN"
	}
	b := &Bot{cfg: cfg, sink: sink}
	if token := strings.TrimSpace(os.Getenv(cfg.TokenEnv)); token != "" && !strings.ContainsAny(token, "/?#") {
		b.endpoint = "https://api.telegram.org/bot" + token + "/"
	}
	return b
}
func (*Bot) ID() string       { return connector.PlatformTelegram }
func (*Bot) Platform() string { return connector.PlatformTelegram }
func (*Bot) Name() string     { return "Telegram" }
func (b *Bot) CanSend() bool  { return b.cfg.Send && b.endpoint != "" }
func (b *Bot) Run(ctx context.Context, sink connector.Sink, st *connector.Status) error {
	if b.endpoint == "" {
		return fmt.Errorf("请配置环境变量 %s", b.cfg.TokenEnv)
	}
	for {
		err := b.poll(ctx, sink)
		if ctx.Err() != nil {
			return ctx.Err()
		}
		if err == nil {
			st.OK()
			continue
		}
		st.Fail(err)
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-time.After(connector.RetryDelay(err, 15*time.Second)):
		}
	}
}

type person struct {
	ID       int64
	First    string `json:"first_name"`
	Last     string `json:"last_name"`
	Username string
	Bot      bool `json:"is_bot"`
}

func (p person) name() string {
	if name := strings.TrimSpace(p.First + " " + p.Last); name != "" {
		return name
	}
	return p.Username
}

type message struct {
	ID   int64 `json:"message_id"`
	Date int64
	Chat struct {
		person
		Title, Type string
	}
	From          person
	Text, Caption string
	Photo         []struct {
		FileID string `json:"file_id"`
	}
}

func (b *Bot) poll(ctx context.Context, sink connector.Sink) error {
	cur, err := sink.Cursor(ctx, b.ID(), "offset")
	if err != nil {
		return err
	}
	var offset int64
	if cur != "" {
		offset, err = strconv.ParseInt(cur, 10, 64)
		if err != nil {
			return err
		}
	}
	var res struct {
		Result []struct {
			ID      int64 `json:"update_id"`
			Message *message
			Channel *message `json:"channel_post"`
		}
	}
	err = botapi.Call(ctx, b.endpoint+"getUpdates", "", map[string]any{"offset": offset, "timeout": 25, "allowed_updates": []string{"message", "channel_post"}}, &res)
	if err != nil {
		return err
	}
	for _, u := range res.Result {
		m := u.Message
		if m == nil {
			m = u.Channel
		}
		if m != nil {
			if err := b.ingest(ctx, sink, *m, false); err != nil {
				return err
			}
		}
		offset = max(offset, u.ID+1)
	}
	if len(res.Result) == 0 {
		return nil
	}
	return sink.SetCursor(ctx, b.ID(), "offset", strconv.FormatInt(offset, 10))
}
func (b *Bot) ingest(ctx context.Context, sink connector.Sink, m message, sent bool) error {
	chat := strconv.FormatInt(m.Chat.ID, 10)
	c := connector.Conversation{ID: connector.ConvID(b.ID(), chat), Source: b.ID(), NativeID: chat, Platform: b.Platform(), Kind: connector.KindGroup, Title: m.Chat.Title}
	if m.Chat.Type == "private" {
		c.Kind = connector.KindP2P
		c.Title = m.Chat.name()
	}
	if c.Title == "" {
		c.Title = chat
	}
	if err := sink.UpsertConversation(ctx, c); err != nil {
		return err
	}
	msg := connector.Message{ID: fmt.Sprintf("%s:%d", c.ID, m.ID), ConversationID: c.ID, Source: b.ID(), SenderID: strconv.FormatInt(m.From.ID, 10), SenderName: m.From.name(), IsBot: m.From.Bot, IsSelf: sent || b.cfg.SelfUserID != 0 && m.From.ID == b.cfg.SelfUserID, Text: m.Text, Type: connector.TypeText, SentAt: time.Unix(m.Date, 0)}
	if msg.SenderName == "" {
		msg.SenderName = c.Title
	}
	if msg.Text == "" {
		msg.Text = m.Caption
	}
	if len(m.Photo) > 0 {
		msg.Type = connector.TypeImage
		msg.ImageKeys = []string{m.Photo[len(m.Photo)-1].FileID}
		msg.ImageCount = 1
		if msg.Text == "" {
			msg.Text = "[图片]"
		}
	} else if msg.Text == "" {
		msg.Type = connector.TypeOther
		msg.Text = "[非文本消息]"
	}
	if name := strings.TrimPrefix(b.cfg.Username, "@"); name != "" {
		for _, word := range strings.FieldsFunc(msg.Text, func(r rune) bool {
			return !(r >= 'A' && r <= 'Z' || r >= 'a' && r <= 'z' || r >= '0' && r <= '9' || r == '_' || r == '@')
		}) {
			if strings.EqualFold(word, "@"+name) {
				msg.MentionsMe = true
				break
			}
		}
	}
	return sink.IngestMessages(ctx, []connector.Message{msg})
}
func (b *Bot) Send(ctx context.Context, chat, text string) error { return b.Reply(ctx, chat, "", text) }
func (b *Bot) Reply(ctx context.Context, chat, target, text string) error {
	if !b.CanSend() {
		return connector.ErrSendUnsupported
	}
	args := map[string]any{"chat_id": chat, "text": text}
	if target != "" {
		id, ok := strings.CutPrefix(target, chat+":")
		n, err := strconv.ParseInt(id, 10, 64)
		if !ok || err != nil || n <= 0 {
			return errors.New("无效的引用消息")
		}
		args["reply_parameters"] = map[string]int64{"message_id": n}
	}
	var res struct{ Result message }
	if err := botapi.Call(ctx, b.endpoint+"sendMessage", "", args, &res); err != nil {
		return err
	}
	// getUpdates does not echo the bot's sends. A storage failure after a
	// successful send must never invite a duplicate external send.
	if strconv.FormatInt(res.Result.Chat.ID, 10) == chat && res.Result.ID != 0 {
		_ = b.ingest(ctx, b.sink, res.Result, true)
	}
	return nil
}
func (b *Bot) Image(ctx context.Context, chat string, m connector.Message, i int) ([]byte, error) {
	if b.endpoint == "" || i < 0 || i >= len(m.ImageKeys) || !strings.HasPrefix(m.ID, chat+":") {
		return nil, errors.New("图片不存在")
	}
	var res struct {
		Result struct {
			Path string `json:"file_path"`
		}
	}
	if err := botapi.Call(ctx, b.endpoint+"getFile", "", map[string]string{"file_id": m.ImageKeys[i]}, &res); err != nil {
		return nil, err
	}
	if res.Result.Path == "" || strings.Contains(res.Result.Path, "..") {
		return nil, errors.New("图片地址异常")
	}
	raw := strings.Replace(b.endpoint, "https://api.telegram.org/", "https://api.telegram.org/file/", 1) + res.Result.Path
	data, err := connector.FetchCDN(ctx, raw, "api.telegram.org")
	if err != nil {
		return nil, errors.New("Telegram 图片下载失败")
	}
	return data, nil
}
