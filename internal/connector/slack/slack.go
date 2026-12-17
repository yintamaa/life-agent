// Package slack polls an explicit allowlist of Slack conversations.
package slack

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/url"
	"os"
	"slices"
	"strings"
	"time"

	"github.com/yintamaa/life-agent/internal/connector/internal/botapi"
	connector "github.com/yintamaa/life-agent/pkg/channel"
)

type Config struct {
	Enabled     bool              `yaml:"enabled"`
	TokenEnv    string            `yaml:"token_env"`
	Channels    map[string]string `yaml:"channels"` // ID -> display name
	SelfUserID  string            `yaml:"self_user_id"`
	Send        bool              `yaml:"send"`
	ThreadLimit int               `yaml:"thread_limit"`
	Interval    time.Duration     `yaml:"interval"`
}

type Client struct {
	cfg             Config
	endpoint, token string
	sink            connector.Sink
}

func New(cfg Config, sink connector.Sink) *Client {
	if cfg.TokenEnv == "" {
		cfg.TokenEnv = "SLACK_TOKEN"
	}
	if cfg.Interval <= 0 {
		cfg.Interval = time.Minute
	}
	return &Client{cfg: cfg, endpoint: "https://slack.com/api/", token: strings.TrimSpace(os.Getenv(cfg.TokenEnv)), sink: sink}
}
func (*Client) ID() string       { return connector.PlatformSlack }
func (*Client) Platform() string { return connector.PlatformSlack }
func (*Client) Name() string     { return "Slack" }
func (c *Client) CanSend() bool  { return c.cfg.Send && c.token != "" && len(c.cfg.Channels) > 0 }
func (c *Client) CanSendTo(channel string) bool {
	_, ok := c.cfg.Channels[channel]
	return ok && c.CanSend()
}
func (c *Client) Run(ctx context.Context, sink connector.Sink, st *connector.Status) error {
	if c.token == "" {
		return fmt.Errorf("请配置环境变量 %s", c.cfg.TokenEnv)
	}
	if len(c.cfg.Channels) == 0 {
		return errors.New("请在 slack.channels 指定会话")
	}
	ids := make([]string, 0, len(c.cfg.Channels))
	for id := range c.cfg.Channels {
		ids = append(ids, id)
	}
	slices.Sort(ids)
	if c.cfg.ThreadLimit < 0 || c.cfg.ThreadLimit > 50 {
		return errors.New("slack.thread_limit 应为 0 到 50")
	}
	// Some installations can read fewer channels per window than are
	// configured. Reduce the batch after a refusal or the loop would hit
	// the same limit every round, starving replies and growing backoff.
	next, threadNext, batch := 0, 0, len(ids)
	return connector.PollLoop(ctx, st, c.cfg.Interval, func(ctx context.Context) error {
		var errs []error
		for i := range batch {
			id := ids[next]
			title := c.cfg.Channels[id]
			err := c.sync(ctx, sink, id, title)
			if err != nil {
				errs = append(errs, fmt.Errorf("%s: %w", title, err))
				// Stop hitting the same endpoint and resume on the denied
				// channel, so the first channel cannot consume every window.
				var limited *botapi.RateLimit
				if errors.As(err, &limited) {
					batch = max(1, i)
					return errors.Join(errs...)
				}
				if ctx.Err() != nil {
					return ctx.Err()
				}
			}
			next = (next + 1) % len(ids)
		}
		if c.cfg.ThreadLimit > 0 && ctx.Err() == nil {
			id := ids[threadNext]
			threadNext = (threadNext + 1) % len(ids)
			if err := c.syncThread(ctx, sink, id); err != nil {
				errs = append(errs, fmt.Errorf("线程 %s: %w", c.cfg.Channels[id], err))
			}
		}
		return errors.Join(errs...)
	})
}

type message struct {
	TS, User, Text, Username, Type string
	Bot                            string `json:"bot_id"`
	Thread                         string `json:"thread_ts"`
}

func (c *Client) normalize(channel string, m message) (connector.Message, error) {
	t, err := time.ParseDuration(m.TS + "s")
	if err != nil || t <= 0 {
		return connector.Message{}, errors.New("Slack 消息时间无效")
	}
	id := connector.ConvID(c.ID(), channel)
	sender := m.User
	if sender == "" {
		sender = m.Bot
	}
	name := m.Username
	if name == "" {
		name = sender
	}
	msg := connector.Message{ID: connector.ConvID(id, m.TS), Source: c.ID(), ConversationID: id, SenderID: sender, SenderName: name, Text: m.Text, Type: connector.TypeText, SentAt: time.Unix(0, int64(t)), IsBot: m.Bot != ""}
	if m.Thread != "" && m.Thread != m.TS {
		msg.ID += ":" + m.Thread
	}
	if c.cfg.SelfUserID != "" {
		msg.IsSelf = m.User == c.cfg.SelfUserID
		msg.MentionsMe = strings.Contains(msg.Text, "<@"+c.cfg.SelfUserID+">")
	}
	if msg.Text == "" {
		msg.Type = connector.TypeOther
		msg.Text = "[非文本消息]"
	}
	return msg, nil
}

func (c *Client) sync(ctx context.Context, sink connector.Sink, channel, title string) error {
	oldest, err := sink.Cursor(ctx, c.ID(), channel)
	if err != nil {
		return err
	}
	if title == "" {
		title = channel
	}
	conv := connector.Conversation{ID: connector.ConvID(c.ID(), channel), Source: c.ID(), NativeID: channel, Platform: c.Platform(), Kind: connector.KindGroup, Title: title}
	if strings.HasPrefix(channel, "D") {
		conv.Kind = connector.KindP2P
	}
	if err := sink.UpsertConversation(ctx, conv); err != nil {
		return err
	}
	q := url.Values{"channel": {channel}, "limit": {"100"}}
	if oldest != "" {
		q.Set("oldest", oldest)
	}
	// Slack returns newest first. Commit the high watermark only after all
	// intervening pages are durable; a retry can safely ingest duplicates.
	// Save the next page separately from the high watermark. A rate
	// limit or restart between pages must not starve the older messages.
	var page struct{ Oldest, Newest, Latest string }
	key := "page:" + channel
	progress, err := sink.Cursor(ctx, c.ID(), key)
	if err != nil {
		return err
	}
	var newest string
	if oldest != "" && progress != "" && json.Unmarshal([]byte(progress), &page) == nil && page.Oldest == oldest && page.Latest != "" && page.Newest != "" {
		newest = page.Newest
		q.Set("latest", page.Latest)
	}
	for {
		var res struct {
			Messages []message
			More     bool `json:"has_more"`
		}
		if err := botapi.Call(ctx, c.endpoint+"conversations.history?"+q.Encode(), c.token, nil, &res); err != nil {
			return err
		}
		if len(res.Messages) == 0 {
			break
		}
		if newest == "" {
			newest = res.Messages[0].TS
		}
		batch := make([]connector.Message, 0, len(res.Messages))
		for _, m := range res.Messages {
			if m.Type != "message" {
				continue
			}
			msg, err := c.normalize(channel, m)
			if err != nil {
				return err
			}
			msg.AlreadyRead = oldest == ""
			batch = append(batch, msg)
		}
		slices.Reverse(batch)
		if err := sink.IngestMessages(ctx, batch); err != nil {
			return err
		}
		if oldest == "" || !res.More {
			break
		}
		latest := res.Messages[len(res.Messages)-1].TS
		if latest == "" || latest == q.Get("latest") {
			return errors.New("Slack 分页未推进")
		}
		page.Oldest, page.Newest, page.Latest = oldest, newest, latest
		checkpoint, _ := json.Marshal(page)
		progress = string(checkpoint)
		if err := sink.SetCursor(ctx, c.ID(), key, progress); err != nil {
			return err
		}
		q.Set("latest", latest)
	}
	if newest == "" {
		if oldest != "" {
			return nil
		}
		newest = "0"
	}
	if err := sink.SetCursor(ctx, c.ID(), channel, newest); err != nil {
		return err
	}
	if progress != "" {
		return sink.SetCursor(ctx, c.ID(), key, "")
	}
	return nil
}
func (c *Client) Send(ctx context.Context, chat, text string) error {
	return c.Reply(ctx, chat, "", text)
}
func (c *Client) Reply(ctx context.Context, chat, target, text string) error {
	if !c.CanSendTo(chat) {
		return connector.ErrSendUnsupported
	}
	args := map[string]any{"channel": chat, "text": text, "unfurl_links": false, "unfurl_media": false, "mrkdwn": false}
	thread := ""
	if target != "" {
		id, ok := strings.CutPrefix(target, chat+":")
		if !ok || id == "" {
			return errors.New("无效的引用消息")
		}
		thread = id
		if _, parent, ok := strings.Cut(id, ":"); ok {
			thread = parent
		}
		args["thread_ts"] = thread
	}
	var res struct {
		TS      string
		Message message
	}
	if err := botapi.Call(ctx, c.endpoint+"chat.postMessage", c.token, args, &res); err != nil {
		return err
	}
	m := res.Message
	m.TS, m.Thread = res.TS, thread
	if m.Text == "" {
		m.Text = text
	}
	if msg, err := c.normalize(chat, m); err == nil {
		msg.IsSelf = true
		_ = c.sink.IngestMessages(ctx, []connector.Message{msg})
	}
	return nil
}
