package connector

import (
	"context"
	"encoding/json"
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

// Only a newly observed plain-text message from this account may propose a run.
// Neither a display name nor the text of a forwarded message establishes identity.
func (c CommandConfig) Attach(m *model.Message, chat string, since time.Time, parent, quote string) {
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

type commandPreference struct {
	Agent string
	Since time.Time
}

func SetCommands(ctx context.Context, sink Sink, source, chat, agent string) error {
	data, err := json.Marshal(commandPreference{Agent: agent, Since: time.Now()})
	if err != nil {
		return err
	}
	return sink.SetCursor(ctx, source, "command:"+chat, string(data))
}

func (c CommandConfig) CommandsFor(ctx context.Context, sink Sink, source, chat string) (CommandConfig, time.Time, error) {
	raw, err := sink.Cursor(ctx, source, "command:"+chat)
	if err != nil {
		return CommandConfig{}, time.Time{}, err
	}
	if raw == "" {
		for _, id := range c.Chats {
			if id == chat {
				return c, time.Time{}, nil
			}
		}
		return CommandConfig{}, time.Time{}, nil
	}
	var pref commandPreference
	if err = json.Unmarshal([]byte(raw), &pref); err != nil {
		return CommandConfig{}, time.Time{}, err
	}
	return CommandConfig{Agent: pref.Agent, Chats: []string{chat}}, pref.Since, nil
}
