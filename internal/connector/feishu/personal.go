package feishu

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"slices"
	"strings"
	"sync"
	"time"

	p "github.com/yintamaa/life-agent/internal/connector/feishu/persona"
	connector "github.com/yintamaa/life-agent/pkg/channel"
)

const PersonalTokenEnv = "LIFEAGENT_FEISHU_PERSONAL_TOKEN"

// PersonalConfig selects a separately provisioned Persona Messaging v1 service.
// The service owns login. Never read credentials from another app's files.
type PersonalConfig struct {
	Endpoint string `yaml:"endpoint"`
	Account  string `yaml:"account"`
	UserID   string `yaml:"user_id"`

	SendChats []string `yaml:"send_chats"`
}

type Personal struct {
	cfg       Config
	service   PersonalConfig
	token, id string
	client    *http.Client
	started   time.Time
	mu        sync.RWMutex
	writable  map[string]bool // conversation -> replies must stay in a topic
}

func NewPersonal(cfg Config) (*Personal, error) {
	if cfg.Personal == nil {
		return nil, errors.New("缺少飞书个人服务配置")
	}
	s := *cfg.Personal
	u, err := url.Parse(s.Endpoint)
	if err != nil || u.Hostname() == "" || u.User != nil || u.RawQuery != "" || u.Fragment != "" ||
		(u.Scheme != "https" && !(u.Scheme == "http" && slices.Contains([]string{"localhost", "127.0.0.1", "::1"}, u.Hostname()))) {
		return nil, errors.New("飞书个人服务地址必须是 HTTPS 或本机回环地址，不能包含凭据或查询参数")
	}
	token := strings.TrimSpace(os.Getenv(PersonalTokenEnv))
	if token == "" || strings.TrimSpace(s.Account) == "" || strings.TrimSpace(s.UserID) == "" {
		return nil, errors.New("飞书个人服务需要绑定 account、user_id 及 LIFEAGENT_FEISHU_PERSONAL_TOKEN 授权")
	}
	s.Endpoint = strings.TrimRight(s.Endpoint, "/")
	id := sha256.Sum256([]byte(s.Endpoint + "\x00" + s.Account + "\x00" + s.UserID))
	if cfg.PollInterval <= 0 {
		cfg.PollInterval = 30 * time.Second
	}
	if cfg.ChatLimit <= 0 {
		cfg.ChatLimit = 100
	}
	return &Personal{cfg: cfg, service: s, token: token, id: fmt.Sprintf("feishu:%x", id[:10]), started: time.Now(),
		client: &http.Client{Timeout: 45 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}}, nil
}
func (c *Personal) ID() string { return c.id }
func (c *Personal) Name() string {
	if c.cfg.Name != "" {
		return c.cfg.Name
	}
	return "飞书"
}
func (c *Personal) Platform() string { return connector.PlatformFeishu }
func (c *Personal) CanSend() bool    { c.mu.RLock(); defer c.mu.RUnlock(); return len(c.writable) > 0 }
func (c *Personal) CanSendTo(chat string) bool {
	c.mu.RLock()
	defer c.mu.RUnlock()
	_, ok := c.writable[chat]
	return ok
}
func (c *Personal) SendBlockedReason() string {
	return "个人消息服务未确认当前账号和会话可写"
}
func (c *Personal) setWrites(chats map[string]bool) { c.mu.Lock(); c.writable = chats; c.mu.Unlock() }
func (c *Personal) Run(ctx context.Context, sink connector.Sink, st *connector.Status) error {
	defer c.setWrites(nil)
	return connector.PollLoop(ctx, st, c.cfg.PollInterval, func(ctx context.Context) error { return c.sync(ctx, sink) })
}

func validSegment(id string) bool {
	return id != "" && id != "." && id != ".." && !strings.ContainsAny(id, "/\\%?#\x00")
}
func (c *Personal) request(ctx context.Context, path string, q url.Values, out *p.MessagingOutgoing) (io.ReadCloser, error) {
	endpoint := c.service.Endpoint + "/api/v1/messaging"
	if path != "" {
		if q == nil {
			q = url.Values{}
		}
		q.Set("account", c.service.Account)
		endpoint += "/lark/" + path + "?" + q.Encode()
	}
	method := http.MethodGet
	var body io.Reader
	if out != nil {
		method = http.MethodPost
		b, err := json.Marshal(out)
		if err != nil {
			return nil, err
		}
		body = bytes.NewReader(b)
	}
	req, err := http.NewRequestWithContext(ctx, method, endpoint, body)
	if err != nil {
		return nil, errors.New("飞书个人消息请求无效")
	}
	req.Header.Set("Authorization", "Bearer "+c.token)
	if out != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	resp, err := c.client.Do(req)
	if err != nil {
		return nil, errors.New("飞书个人消息服务连接失败")
	}
	if resp.StatusCode != 200 && resp.StatusCode != 201 {
		resp.Body.Close()
		if resp.StatusCode == 401 || resp.StatusCode == 403 || resp.StatusCode == 409 {
			c.setWrites(nil)
		}
		return nil, fmt.Errorf("飞书个人消息服务返回 HTTP %d", resp.StatusCode)
	}
	return resp.Body, nil
}
func (c *Personal) call(ctx context.Context, path string, q url.Values, out *p.MessagingOutgoing, dst any) error {
	r, err := c.request(ctx, path, q, out)
	if err != nil {
		return err
	}
	defer r.Close()
	b, err := io.ReadAll(io.LimitReader(r, 16<<20+1))
	if err != nil || len(b) > 16<<20 || json.Unmarshal(b, dst) != nil {
		return errors.New("飞书个人消息服务响应无效")
	}
	return nil
}

var errIdentity = errors.New("飞书个人服务账号不匹配或登录已失效")

func (c *Personal) identity(ctx context.Context) error {
	var me p.MessagingMe
	if err := c.call(ctx, "me", nil, nil, &me); err != nil {
		return err
	}
	if me.Account != c.service.Account || me.UserID != c.service.UserID {
		c.setWrites(nil)
		return errIdentity
	}
	return nil
}
func (c *Personal) probe(ctx context.Context) (bool, error) {
	var catalog p.MessagingSources
	if err := c.call(ctx, "", nil, nil, &catalog); err != nil {
		return false, err
	}
	i := slices.IndexFunc(catalog.Sources, func(s p.MessagingSource) bool { return s.ID == "lark" })
	if i < 0 {
		return false, errors.New("个人消息服务未启用 Lark 扩展")
	}
	var st p.MessagingStatus
	if err := c.call(ctx, "status", nil, nil, &st); err != nil {
		return false, err
	}
	if !st.Configured || !st.Connected || !st.SignedIn {
		return false, errIdentity
	}
	caps := catalog.Sources[i].Capabilities
	return slices.Contains(caps, "send") && !slices.Contains(caps, "read_only"), c.identity(ctx)
}

func (c *Personal) sync(ctx context.Context, sink connector.Sink) (err error) {
	defer func() {
		if err != nil {
			c.setWrites(nil)
		}
	}()
	send, err := c.probe(ctx)
	if err != nil {
		return err
	}
	writes := map[string]bool{}
	cursors := map[string]bool{}
	cursor := ""
	for remaining := c.cfg.ChatLimit; remaining > 0; {
		var page p.MessagingConversationPage
		if err := c.call(ctx, "conversations", url.Values{"cursor": {cursor}, "limit": {fmt.Sprint(min(remaining, 100))}}, nil, &page); err != nil {
			return err
		}
		if page.Account != c.service.Account {
			return errIdentity
		}
		for _, ch := range page.Conversations {
			if remaining == 0 {
				break
			}
			remaining--
			if !validSegment(ch.ID) {
				return errors.New("飞书会话标识无效")
			}
			kind := connector.KindGroup
			if ch.Kind == "direct" || ch.Kind == "bot" {
				kind = connector.KindP2P
			}
			conv := connector.Conversation{Source: c.id, ID: connector.ConvID(c.id, ch.ID), NativeID: ch.ID, Title: ch.Name, Platform: c.Platform(), Kind: kind}
			if err := sink.UpsertConversation(ctx, conv); err != nil {
				return err
			}
			topic, err := c.syncChat(ctx, sink, conv)
			if err != nil {
				return err
			}
			if send && c.cfg.Send && slices.Contains(c.service.SendChats, ch.ID) {
				writes[ch.ID] = topic || ch.Kind == "topic_group"
			}
		}
		cursor = page.NextCursor
		if cursor == "" {
			break
		}
		if cursors[cursor] || len(page.Conversations) == 0 {
			return errors.New("飞书会话分页未前进")
		}
		cursors[cursor] = true
	}
	c.setWrites(writes)
	return nil
}

func (c *Personal) syncChat(ctx context.Context, sink connector.Sink, conv connector.Conversation) (bool, error) {
	key := "position:" + conv.NativeID
	after, err := sink.Cursor(ctx, c.id, key)
	if err != nil {
		return false, err
	}
	initial := after == ""
	// A successful empty page is also a completed initial sync.
	after = strings.TrimPrefix(after, "cursor:")
	topic := false
	for pages := 0; pages < 20; pages++ {
		var page p.MessagingMessagePage
		q := url.Values{"limit": {"100"}}
		if after != "" {
			q.Set("after", after)
		}
		if err := c.call(ctx, "conversations/"+url.PathEscape(conv.NativeID)+"/messages", q, nil, &page); err != nil {
			return false, err
		}
		if page.Account != c.service.Account {
			return false, errIdentity
		}
		topic = topic || page.Topic
		var batch []connector.Message
		pending := false
		next := after
		for _, item := range page.Messages {
			if !validSegment(item.ID) || item.Position == "" {
				return false, errors.New("飞书消息缺少标识或位置")
			}
			if item.State == "pending" {
				pending = true
				break
			}
			next = item.Position
			if item.Private || item.Recalled || item.State != "" || item.CreatedAt.IsZero() {
				continue
			}
			m := c.normalize(conv, item, initial)
			batch = append(batch, m)
		}
		if len(batch) > 0 {
			if err := sink.IngestMessages(ctx, batch); err != nil {
				return false, err
			}
		}
		if !pending && page.HasNewer && page.NewerCursor != "" {
			next = page.NewerCursor
		}
		if next != after || (initial && !pending && !page.HasNewer) {
			if err := sink.SetCursor(ctx, c.id, key, "cursor:"+next); err != nil {
				return false, err
			}
		} else if !pending && page.HasNewer {
			return false, errors.New("飞书消息分页未前进")
		}
		if pending || !page.HasNewer {
			break
		}
		after = next
	}
	return topic, nil
}

func (c *Personal) normalize(conv connector.Conversation, item p.MessagingMessage, initial bool) connector.Message {
	m := connector.Message{
		ID: connector.ConvID(c.id, item.ID), Source: c.id, ConversationID: conv.ID,
		SenderID: item.Sender.ID, SenderName: item.Sender.Name, IsSelf: item.Mine,
		IsBot: item.Sender.Kind == "bot", Type: connector.TypeText, Text: item.Text,
		SentAt: item.CreatedAt, AlreadyRead: initial,
	}
	plain := len(item.Parts) > 0
	for _, part := range item.Parts {
		if part.Kind != "text" && part.Kind != "mention" {
			plain = false
		}
		switch part.Kind {
		case "image":
			if m.Type != connector.TypeVideo {
				m.Type = connector.TypeImage
			}
			m.ImageCount++
		case "video":
			m.Type = connector.TypeVideo
			if part.Poster != nil {
				m.ImageCount++
			}
		case "mention":
			m.MentionsMe = m.MentionsMe || part.UserID == c.service.UserID
		}
	}
	if item.Sender.Kind == "system" {
		m.Type = connector.TypeSystem
	}
	if !initial && plain && item.Sender.Kind == "user" && item.Sender.ID == c.service.UserID && !item.Edited && item.ClientID == "" {
		var parent, quote string
		if r := item.ReplyTo; r != nil && !r.Recalled {
			parent, quote = r.ID, r.Summary
		}
		c.cfg.Commands.Attach(&m, conv.NativeID, c.started, parent, quote)
	}
	return m
}
