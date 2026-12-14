package feishu

import (
	"errors"
	"slices"
	"strings"
	"time"
	"unicode"

	"github.com/yintamaa/life-agent/internal/model"
)

type CommandConfig struct {
	Agent  string   `yaml:"agent"`
	Chats  []string `yaml:"chats"`
	Prefix string   `yaml:"prefix"`
}

func (c Config) Validate(agents map[string]bool) error {
	a := c.Commands
	if a.Agent != "" && (!agents[a.Agent] || len(a.Chats) == 0 || slices.Contains(a.Chats, "")) {
		return errors.New("feishu.commands 需要有效的 agent 预设及明确的 chats 会话列表")
	}
	if p := a.Prefix; p != "" && (!strings.HasPrefix(p, "/") || len(p) < 2 || strings.ContainsAny(p, " \t\n\r：:") || strings.EqualFold(p, "/stop")) {
		return errors.New("feishu.commands.prefix 需为单独的斜杠命令，/stop 已保留")
	}
	return nil
}

// Only a newly observed plain-text message from this account may propose a run.
// Neither a display name nor the text of a forwarded message establishes identity.
func (c CommandConfig) attach(m *model.Message, chat string, since time.Time, parent, quote string) {
	if c.Agent == "" || !slices.Contains(c.Chats, chat) || !m.IsSelf || m.IsBot || m.SenderID == "" || m.Type != model.TypeText || m.SentAt.Before(since) || time.Since(m.SentAt) > 10*time.Minute {
		return
	}
	text := strings.TrimSpace(m.Text)
	if strings.HasSuffix(text, "🤖") || strings.HasSuffix(text, model.AIReplySuffix) {
		return
	}
	for strings.HasPrefix(text, "@") {
		i := strings.IndexFunc(text, unicode.IsSpace)
		if i < 0 {
			return
		}
		text = strings.TrimSpace(text[i:])
	}
	word, rest := text, ""
	if i := strings.IndexFunc(text, func(r rune) bool { return unicode.IsSpace(r) || r == ':' || r == '：' }); i >= 0 {
		word, rest = text[:i], strings.TrimSpace(strings.TrimLeft(text[i:], ":："))
	}
	stop := strings.EqualFold(text, "/stop") && parent != ""
	if !stop {
		if c.Prefix != "" {
			if !strings.EqualFold(word, c.Prefix) {
				return
			}
		} else if !strings.EqualFold(word, "/ai") && !strings.EqualFold(word, "/agent") {
			return
		}
		if rest == "" {
			if parent == "" {
				return
			}
			rest = "请根据引用消息起草回复。"
		}
		if len([]rune(rest)) > 4000 {
			return
		}
	}
	m.Command = &model.OwnerCommand{Agent: c.Agent, Request: rest, Stop: stop, Quote: quote}
	if parent != "" {
		m.Command.ParentID = model.ConvID(m.Source, parent)
	}
}
