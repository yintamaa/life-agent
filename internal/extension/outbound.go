package extension

import (
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"errors"
	"slices"
	"strings"
	"time"
	"unicode/utf8"

	connector "github.com/yintamaa/life-agent/pkg/channel"
)

// The provider must change its option key if the account, chat or scope changes.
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

// ManualSend is scoped to the interactive Web composer. It never grants
// CanSendTo to a workflow or background sender.
func (a *Archive) ManualSend() bool {
	return a.pkg.manualSend && a.live.Load() != nil
}

// Only LarkAgentX defines inbox threads as chat:root. A colon in the
// chat would change the destination when the plugin splits the thread.
func (a *Archive) CanReplyManual(chat string) bool {
	return a.ID() == LarkxSource && a.ManualSend() && slices.Contains(a.pkg.Connector.Capabilities, "inbox") && validThreadPart(chat)
}

func validThreadPart(id string) bool {
	return id != "" && id != "0" && strings.TrimSpace(id) == id && utf8.ValidString(id) && !strings.ContainsAny(id, ":\x00\r\n")
}

// MessageTarget has already checked local ownership and removed the source
// prefix. Reverse the chat and message encoding used by Archive.ingest.
func replyThread(chat, target string) (string, error) {
	enc := base64.RawURLEncoding
	suffix, ok := strings.CutPrefix(target, enc.EncodeToString([]byte(chat))+":")
	id, err := enc.Strict().DecodeString(suffix)
	if !ok || err != nil || !validThreadPart(chat) || !validThreadPart(string(id)) || enc.EncodeToString(id) != suffix {
		return "", errors.New("无法确认要回复的飞书消息，未发送")
	}
	return chat + ":" + string(id), nil
}

// LarkAgentX binds its owner option to account, target and scope. Return
// only a fingerprint to the browser and repeat preparation on submission.
func (p outboundPlan) ownerOption(chat string) (string, string) {
	if len(p.Options) != 1 || strings.TrimSpace(p.Options[0].OptionKey) == "" || !p.allows(chat, p.Options[0].OptionKey) {
		return "", ""
	}
	key := p.Options[0].OptionKey
	sum := sha256.Sum256([]byte(chat + "\x00" + p.Options[0].ChatScope + "\x00" + key))
	return key, hex.EncodeToString(sum[:])
}

func (a *Archive) PrepareManual(ctx context.Context, chat string) (string, error) {
	s := a.live.Load()
	if s == nil || !a.pkg.manualSend {
		return "", connector.ErrSendUnsupported
	}
	req := outboundRequest{Contribution: s.contribution, Channel: s.contribution, Target: chat, Text: "probe"}
	var plan outboundPlan
	if err := s.invoke(ctx, "connector.outbound.prepare", req, &plan); err != nil || a.live.Load() != s {
		return "", errors.New("飞书连接发生变化或检查超时，请重试")
	}
	_, fingerprint := plan.ownerOption(chat)
	if fingerprint == "" {
		return "", errors.New("飞书插件未能确认当前账号可以向此会话发送消息")
	}
	return fingerprint, nil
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
	if reply != "" || !a.CanSendTo(chat) {
		return connector.ErrSendUnsupported
	}
	_, err := a.deliver(ctx, chat, text, key, "", "")
	return err
}

func (a *Archive) SendManual(ctx context.Context, chat, reply, text, key, fingerprint string) (string, error) {
	if fingerprint == "" || !a.ManualSend() {
		return "", connector.ErrSendUnsupported
	}
	var thread string
	if reply != "" {
		if !a.CanReplyManual(chat) {
			return "", connector.ErrSendUnsupported
		}
		var err error
		thread, err = replyThread(chat, reply)
		if err != nil {
			return "", err
		}
		// inbox.reply has no option_key. Serialize with login/logout so that
		// the account cannot change between the final check and dispatch.
		a.login.mu.Lock()
		defer a.login.mu.Unlock()
	}
	return a.deliver(ctx, chat, text, key, fingerprint, thread)
}

func (a *Archive) deliver(ctx context.Context, chat, text, key, fingerprint, thread string) (string, error) {
	s := a.live.Load()
	if s == nil || strings.TrimSpace(key) == "" {
		return "", connector.ErrSendUnsupported
	}
	if strings.TrimSpace(text) == "" || strings.ContainsRune(text, 0) ||
		(a.ID() == LarkxSource && utf8.RuneCountInString(text) > 4000) {
		return "", errors.New("请检查消息内容和长度")
	}
	if state, err := s.status(ctx); err != nil || state != "ok" {
		s.writable.Store(nil)
		s.wake()
		return "", errors.New("连接已失效，消息未发送")
	}
	req := outboundRequest{Contribution: s.contribution, Channel: s.contribution, Target: chat, Text: text}
	binding := a.pkg.bindings[chat]
	var plan outboundPlan
	if err := s.invoke(ctx, "connector.outbound.prepare", req, &plan); err != nil {
		s.writable.Store(nil)
		s.wake()
		return "", errors.New("插件未能完成发送检查，消息未发送")
	}
	if fingerprint != "" {
		var current string
		binding, current = plan.ownerOption(chat)
		if current != fingerprint {
			return "", errors.New("账号或会话权限已变化，消息未发送。请重新检查后再确认")
		}
	}
	if !plan.allows(chat, binding) || a.live.Load() != s || ctx.Err() != nil {
		s.writable.Store(nil)
		s.wake()
		return "", errors.New("未能确认发送账号、目标会话或消息内容，消息未发送")
	}

	sum := sha256.Sum256([]byte(a.ID() + "\x00" + chat + "\x00" + key))
	req.OptionKey, req.ResolvedTarget, req.RequestKey = binding, chat, hex.EncodeToString(sum[:])
	if thread != "" {
		// Persona inbox.reply acknowledges with {}. Never retry via a
		// normal send: it would lose the thread and risk a duplicate.
		params := map[string]string{"contribution": s.contribution, "thread": thread, "text": text, "client_id": req.RequestKey}
		var ack map[string]any
		err := s.invoke(ctx, "connector.inbox.reply", params, &ack)
		s.wake()
		if err != nil || ack == nil || len(ack) != 0 {
			return "", ErrDeliveryUnknown
		}
		return "", nil
	}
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
				return receipt.MessageRef, nil
			}
		case "refused", "unavailable":
			return "", errors.New("扩展拒绝发送或当前不可用")
		}
	}
	return "", ErrDeliveryUnknown
}

var ErrDeliveryUnknown = errors.New("发送结果未确认，请先核对原会话，勿重复发送")
