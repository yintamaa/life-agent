package agent

import (
	"errors"
	"strings"
	"time"
)

// Chat describes an optional text-only first attempt for a fresh interactive
// turn. Prompt on Spec remains the complete native request, including context
// for an upgrade. No ephemeral thread ID is ever persisted or resumed.
type Chat struct {
	Instructions string `json:"instructions"`
	Prompt       string `json:"prompt"`
	Escalate     string `json:"escalate"`
}

var errNativeRequired = errors.New("native turn required")

func (c Chat) params() map[string]any {
	return map[string]any{
		"ephemeral": true, "isolatedDynamicTools": true,
		"dynamicTools": []any{}, "environments": []any{}, "selectedCapabilityRoots": []any{},
		"baseInstructions":      c.Instructions,
		"developerInstructions": "没有工具或执行权限。需要执行、读取外部信息、核实实时事实或无法凭对话可靠回答时，只输出 " + c.Escalate + " 交由完整助手处理。禁止声称已执行操作。",
	}
}

// Keep the latest partial message in memory only. Never send control tokens
// to the display, even if a marker is split across multiple notifications.
type draft struct {
	id   string
	text strings.Builder
	last time.Time
}

func (d *draft) add(id, delta string, s Spec) {
	if s.Preview == nil || delta == "" {
		return
	}
	if id != d.id {
		d.id = id
		d.text.Reset()
		d.last = time.Time{}
	}
	if d.text.Len() > 64<<10 {
		return
	}
	d.text.WriteString(delta)
	if time.Since(d.last) < 350*time.Millisecond {
		return
	}
	value := d.text.String()
	if s.Chat != nil && (strings.HasPrefix(s.Chat.Escalate, strings.TrimSpace(value)) || strings.HasPrefix(strings.TrimSpace(value), s.Chat.Escalate)) {
		return
	}
	d.last = time.Now()
	s.Preview(value)
}
