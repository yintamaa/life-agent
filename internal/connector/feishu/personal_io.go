package feishu

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"errors"
	"fmt"
	"io"
	"net/url"
	"os"
	"strings"

	"github.com/yintamaa/life-agent/internal/connector"
	p "github.com/yintamaa/life-agent/internal/connector/feishu/persona"
	"github.com/yintamaa/life-agent/internal/model"
)

func (c *Personal) message(ctx context.Context, id string) (p.MessagingMessage, error) {
	var a p.MessagingMessageAnswer
	if !validSegment(id) {
		return a.Message, errors.New("无效消息 ID")
	}
	if err := c.call(ctx, "messages/"+url.PathEscape(id), nil, nil, &a); err != nil {
		return a.Message, err
	}
	if a.Account != c.service.Account || a.Message.ID != id || a.Message.Private || a.Message.Recalled || a.Message.State != "" {
		return p.MessagingMessage{}, errors.New("原消息已不可用")
	}
	return a.Message, nil
}

func (c *Personal) Send(ctx context.Context, chat, text string) error {
	return c.SendOnce(ctx, chat, "", text, rand.Text())
}
func (c *Personal) Reply(ctx context.Context, chat, id, text string) error {
	return c.SendOnce(ctx, chat, id, text, rand.Text())
}

func (c *Personal) SendOnce(ctx context.Context, chat, reply, text, key string) error {
	c.mu.RLock()
	topic, ok := c.writable[chat]
	c.mu.RUnlock()
	if !ok || !validSegment(chat) || key == "" {
		return connector.ErrSendUnsupported
	}
	send, err := c.probe(ctx)
	if err != nil || !send {
		c.setWrites(nil)
		return connector.ErrSendUnsupported
	}
	if reply != "" {
		m, err := c.message(ctx, reply)
		if err != nil || m.CanReply != nil && !*m.CanReply {
			return errors.New("原消息不可引用，已取消发送")
		}
	}
	sum := sha256.Sum256([]byte(c.id + "\x00" + chat + "\x00" + key))
	sum[6] = sum[6]&0xf | 0x40
	sum[8] = sum[8]&0x3f | 0x80
	clientID := fmt.Sprintf("%x-%x-%x-%x-%x", sum[:4], sum[4:6], sum[6:8], sum[8:10], sum[10:16])
	out := p.MessagingOutgoing{ExpectUser: c.service.UserID, ClientID: clientID, Text: text, ReplyTo: reply, Thread: topic && reply != ""}
	var receipt p.MessagingSendReceipt
	unknown := errors.New("发送结果待核实，请查看原会话，系统不会自动重发")
	if err := c.call(ctx, "conversations/"+url.PathEscape(chat)+"/messages", nil, &out, &receipt); err != nil || receipt.MessageID == "" {
		return unknown
	}
	echo, err := c.message(ctx, receipt.MessageID)
	if err != nil || !echo.Mine || echo.Sender.ID != c.service.UserID || echo.ClientID != "" && echo.ClientID != clientID {
		return unknown
	}
	return nil
}

// Only fetch source-relative media from the bound account and original message.
// A remote message must never redirect a credentialed request to another origin.
func (c *Personal) media(ctx context.Context, id string, index int, video bool) (io.ReadCloser, error) {
	if err := c.identity(ctx); err != nil {
		return nil, err
	}
	m, err := c.message(ctx, id)
	if err != nil {
		return nil, err
	}
	var raw string
	for _, part := range m.Parts {
		var ref string
		switch {
		case video && part.Kind == "video":
			ref = part.Media
		case !video && part.Kind == "image":
			ref = part.Media
		case !video && part.Kind == "video" && part.Poster != nil:
			ref = part.Poster.Media
		default:
			continue
		}
		if index == 0 {
			raw = ref
			break
		}
		index--
	}
	u, err := url.Parse(raw)
	invalid := errors.New("无效媒体引用")
	if err != nil || u.IsAbs() || u.Host != "" || u.Fragment != "" || u.User != nil {
		return nil, invalid
	}
	parts := strings.Split(u.Path, "/")
	if !(len(parts) == 2 && parts[0] == "media" || len(parts) == 4 && parts[0] == "messages" && parts[1] == id && parts[2] == "media") {
		return nil, invalid
	}
	for _, s := range parts {
		if !validSegment(s) {
			return nil, invalid
		}
	}
	return c.request(ctx, u.EscapedPath(), u.Query(), nil)
}
func (c *Personal) Image(ctx context.Context, _ string, m model.Message, index int) ([]byte, error) {
	r, err := c.media(ctx, m.ID, index, false)
	if err != nil {
		return nil, err
	}
	defer r.Close()
	return connector.ReadImage(r)
}
func (c *Personal) Video(ctx context.Context, _ string, m model.Message) (io.ReadSeekCloser, error) {
	r, err := c.media(ctx, m.ID, 0, true)
	if err != nil {
		return nil, err
	}
	defer r.Close()
	f, err := os.CreateTemp("", "lifeagent-video-*")
	if err != nil {
		return nil, err
	}
	if err := os.Remove(f.Name()); err != nil {
		f.Close()
		return nil, err
	}
	const limit = 512 << 20
	n, err := io.Copy(f, io.LimitReader(r, limit+1))
	if err != nil || n > limit {
		f.Close()
		return nil, errors.New("视频读取失败或超过 512 MiB")
	}
	if _, err = f.Seek(0, io.SeekStart); err != nil {
		f.Close()
		return nil, err
	}
	return f, nil
}
