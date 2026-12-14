package extension

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/yintamaa/life-agent/internal/connector"
)

// Only an explicitly provisioned user option may be used. A provider must
// change its option key if the account, chat or scope changes.
type outboundRequest struct {
	Contribution   string `json:"contribution"`
	Channel        string `json:"channel"`
	Target         string `json:"target"`
	Text           string `json:"text"`
	OptionKey      string `json:"option_key,omitempty"`
	ResolvedTarget string `json:"resolved_target,omitempty"`
	RequestKey     string `json:"request_key,omitempty"`
}

type outboundOption struct {
	OptionKey      string `json:"option_key"`
	Identity       string `json:"identity"`
	ChatScope      string `json:"chat_scope"`
	ResolvedTarget string `json:"resolved_target"`
	Disabled       bool   `json:"disabled"`
}

type outboundPlan struct {
	Supported       bool             `json:"supported"`
	CanonicalTarget string           `json:"canonical_target"`
	Options         []outboundOption `json:"options"`
}

func (p outboundPlan) allows(chat, binding string) bool {
	if !p.Supported || p.CanonicalTarget != chat || binding == "" || chat == "" {
		return false
	}
	matches := 0
	for _, opt := range p.Options {
		if opt.OptionKey != binding {
			continue
		}
		if opt.Disabled || opt.Identity != "user" || opt.ResolvedTarget != chat ||
			(opt.ChatScope != "owner_dm" && opt.ChatScope != "group") {
			return false
		}
		matches++
	}
	return matches == 1
}

type outboundAccess struct {
	account string
	checked time.Time
	chats   map[string]bool
}

// Do not advertise an unverified binding as writable. Probe only explicitly
// configured chats, using the read-only RPC, never the delivery method.
func (a *Archive) refreshOutbound(ctx context.Context, s *process, account string) {
	if len(a.pkg.bindings) == 0 {
		return
	}
	if prev := s.writable.Load(); prev != nil && prev.account == account && time.Since(prev.checked) < time.Minute {
		return
	}
	s.writable.Store(nil)
	ctx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	access := &outboundAccess{account: account, checked: time.Now(), chats: make(map[string]bool)}
	for chat, binding := range a.pkg.bindings {
		if ctx.Err() != nil {
			break
		}
		req := outboundRequest{Contribution: s.contribution, Channel: s.contribution, Target: chat, Text: "probe"}
		if s.prepare(ctx, req, binding) {
			access.chats[chat] = true
		}
	}
	s.writable.Store(access)
}

func (s *process) prepare(ctx context.Context, req outboundRequest, binding string) bool {
	var plan outboundPlan
	return s.invoke(ctx, "connector.outbound.prepare", req, &plan) == nil && plan.allows(req.Target, binding)
}

func (a *Archive) CanSend() bool {
	if s := a.live.Load(); s != nil {
		if access := s.writable.Load(); access != nil {
			return len(access.chats) > 0
		}
	}
	return false
}

func (a *Archive) CanSendTo(chat string) bool {
	if s := a.live.Load(); s != nil {
		if access := s.writable.Load(); access != nil {
			return access.chats[chat]
		}
	}
	return false
}

// Unkeyed calls cannot safely recover from an ambiguous transport failure.
func (a *Archive) Send(context.Context, string, string) error {
	return connector.ErrSendUnsupported
}

func (a *Archive) SendOnce(ctx context.Context, chat, reply, text, key string) error {
	s := a.live.Load()
	if s == nil || !a.CanSendTo(chat) || reply != "" || strings.TrimSpace(key) == "" {
		return connector.ErrSendUnsupported
	}
	if strings.TrimSpace(text) == "" || strings.ContainsRune(text, 0) ||
		(a.ID() == LarkxSource && utf8.RuneCountInString(text) > 4000) {
		return errors.New("请检查消息内容和长度")
	}
	if state, err := s.status(ctx); err != nil || state != "ok" {
		s.writable.Store(nil)
		s.wake()
		return errors.New("连接已失效，消息未发送")
	}
	req := outboundRequest{Contribution: s.contribution, Channel: s.contribution, Target: chat, Text: text}
	binding := a.pkg.bindings[chat]
	if !s.prepare(ctx, req, binding) || a.live.Load() != s || ctx.Err() != nil {
		s.writable.Store(nil)
		s.wake()
		return errors.New("未能确认发送账号、目标会话或消息内容，消息未发送")
	}

	sum := sha256.Sum256([]byte(a.ID() + "\x00" + chat + "\x00" + key))
	req.OptionKey, req.ResolvedTarget, req.RequestKey = binding, chat, hex.EncodeToString(sum[:])
	var receipt struct {
		Outcome    string `json:"outcome"`
		MessageRef string `json:"message_ref"`
	}
	err := s.invoke(ctx, "connector.outbound.send", req, &receipt)
	s.wake()
	if err == nil {
		switch receipt.Outcome {
		case "sent", "already_delivered":
			if strings.TrimSpace(receipt.MessageRef) != "" {
				return nil
			}
		case "refused", "unavailable":
			return errors.New("扩展拒绝发送或当前不可用")
		}
	}
	return ErrDeliveryUnknown
}

var ErrDeliveryUnknown = errors.New("发送结果未确认，请先核对原会话，勿重复发送")
