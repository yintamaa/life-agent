package extension

import (
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strings"

	model "github.com/yintamaa/life-agent/pkg/channel"
)

var ErrNoHistory = errors.New("当前插件未提供飞书历史记录")

type HistoryPage struct {
	Messages []model.Message `json:"messages"`
	Before   int64           `json:"before"`
}

func (s *process) offers(ctx context.Context, method, name string) (bool, error) {
	var list ConnectorTools
	if err := s.invoke(ctx, method, ConnectorParams{Contribution: s.contribution}, &list); err != nil {
		return false, err
	}
	return slices.ContainsFunc(list.Tools, func(t ConnectorTool) bool { return t.Name == name }), nil
}

// Use a native position cursor independently of local time and insertion order.
// A page may overlap the local cache, or contain no visible messages at all.
func (a *Archive) History(ctx context.Context, conv model.Conversation, before int64) (HistoryPage, error) {
	var out HistoryPage
	s := a.live.Load()
	if s == nil || a.ID() != LarkxSource || conv.Source != a.ID() || !validThreadPart(conv.NativeID) ||
		conv.ID != model.ConvID(a.ID(), base64.RawURLEncoding.EncodeToString([]byte(conv.NativeID))) || !slices.Contains(a.pkg.Supported, "tools") {
		return out, ErrNoHistory
	}
	const name = "larkx_history"
	ok, err := s.offers(ctx, "connector.tools.list", name)
	if err != nil {
		return out, err
	}
	if !ok {
		return out, ErrNoHistory
	}
	args := map[string]any{"chat": conv.NativeID, "limit": 50}
	if before > 0 {
		args["before"] = before
	}
	raw, _ := json.Marshal(args)
	var res ConnectorCallResult
	req := ConnectorCallParams{Contribution: s.contribution, Name: name, Args: raw}
	if err := s.invoke(ctx, "connector.tools.call", req, &res); err != nil {
		return out, err
	}
	var page struct {
		Chat     string                    `json:"chat"`
		Messages []ConnectorArchiveMessage `json:"messages"`
		Before   *int64                    `json:"before"`
	}
	if a.live.Load() != s || len(res.Text) > 4<<20 || json.Unmarshal([]byte(res.Text), &page) != nil ||
		page.Chat != conv.NativeID || page.Before == nil || *page.Before < 0 || before > 0 && *page.Before >= before ||
		page.Messages == nil || len(page.Messages) > 50 {
		return out, errors.New("飞书历史消息无效")
	}
	out.Before = *page.Before
	out.Messages = make([]model.Message, 0, len(page.Messages))
	for _, m := range page.Messages {
		if msg, ok := archiveMessage(conv, m); ok {
			out.Messages = append(out.Messages, msg)
		}
	}
	return out, nil
}

func (a *Archive) MarkRead(ctx context.Context, chat, target, fingerprint, op string) error {
	a.login.mu.Lock()
	defer a.login.mu.Unlock()
	s := a.live.Load()
	const name = "larkx_mark_read"
	if s == nil || a.ID() != LarkxSource || op == "" || !slices.Contains(a.pkg.Connector.Capabilities, "actions") {
		return errors.New("当前连接不支持飞书已读回执")
	}
	thread, err := replyThread(chat, target)
	if err != nil {
		return errors.New("无法确认已读消息")
	}
	if ok, err := s.offers(ctx, "connector.actions.list", name); err != nil || !ok {
		return errors.New("请检查飞书插件是否支持已读回执")
	}
	current, err := a.PrepareManual(ctx, chat)
	if err != nil || current != fingerprint || a.live.Load() != s {
		return errors.New("请重新检查当前飞书账号")
	}
	args := map[string]string{"chat": chat, "message_id": strings.TrimPrefix(thread, chat+":")}
	binding, _ := json.Marshal([]any{op, fingerprint, args})
	req := map[string]any{"contribution": s.contribution, "name": name, "args": args,
		"request_id": fmt.Sprintf("manual-read-%x", sha256.Sum256(binding))}
	var res ConnectorCallResult
	if err := s.invoke(ctx, "connector.actions.do", req, &res); err != nil || res.Text != "Marked read" {
		return errors.New("飞书未确认已读回执")
	}
	return nil
}

func (a *Archive) CanReact(ctx context.Context, chat string) bool {
	s := a.live.Load()
	if s == nil || !a.CanReplyManual(chat) || !slices.Contains(a.pkg.Connector.Capabilities, "actions") {
		return false
	}
	ok, err := s.offers(ctx, "connector.actions.list", "larkx_react")
	return err == nil && ok && a.live.Load() == s
}

// Only an explicit local user gesture may invoke this single action. A
// workflow cannot use the manual binding or select an arbitrary action.
func (a *Archive) React(ctx context.Context, chat, target, key string, active bool, fingerprint, op string) error {
	a.login.mu.Lock()
	defer a.login.mu.Unlock()
	s := a.live.Load()
	if !emotionKey.MatchString(key) || op == "" || !a.CanReact(ctx, chat) {
		return errors.New("当前会话无法回应")
	}
	thread, err := replyThread(chat, target)
	if err != nil {
		return err
	}
	current, err := a.PrepareManual(ctx, chat)
	if err != nil || current != fingerprint || a.live.Load() != s {
		return errors.New("请重新检查当前飞书账号")
	}
	args := map[string]any{"chat": chat, "message_id": strings.TrimPrefix(thread, chat+":"), "key": key, "active": active}
	binding, _ := json.Marshal([]any{op, fingerprint, args})
	req := map[string]any{"contribution": s.contribution, "name": "larkx_react", "args": args,
		"request_id": fmt.Sprintf("manual-reaction-%x", sha256.Sum256(binding))}
	var res ConnectorCallResult
	if err := s.invoke(ctx, "connector.actions.do", req, &res); err != nil || res.Text == "" {
		return errors.New("飞书未确认表情回应，请刷新核对")
	}
	return nil
}
