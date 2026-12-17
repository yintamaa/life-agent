package feishu

import (
	"errors"
	"slices"
	"strings"

	connector "github.com/yintamaa/life-agent/pkg/channel"
)

type CommandConfig = connector.CommandConfig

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
