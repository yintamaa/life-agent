package config

import (
	"bytes"
	"fmt"
	"io"
	"os"
	"reflect"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/yintamaa/life-agent/internal/triage"
	"github.com/yintamaa/life-agent/pkg/configedit"
	"gopkg.in/yaml.v3"
)

func durationLabel(d time.Duration) string {
	if d%time.Hour == 0 {
		return fmt.Sprintf("%dh", d/time.Hour)
	}
	if d%time.Minute == 0 {
		return fmt.Sprintf("%dm", d/time.Minute)
	}
	return d.String()
}

func fields(c *Config) []configedit.Field {
	var result []configedit.Field
	add := func(key, label, hint, kind string, value any) {
		group, _, _ := strings.Cut(key, ".")
		result = append(result, configedit.Field{Key: key, Label: label, Hint: hint, Kind: kind, Group: group, Value: fmt.Sprint(value)})
	}
	t := c.Triage
	add("triage.vip", "重要联系人", "按发送者昵称包含的文字匹配，每行一个。", "list", strings.Join(t.VIP, "\n"))
	add("triage.mute_patterns", "静音会话", "按会话标题匹配正则，每行一条。仍计未读，优先于重要联系人。", "patterns", strings.Join(t.MutePatterns, "\n"))
	add("triage.self_names", "我的昵称", "识别纯文本中的 @我。每行一个昵称，不含 @。", "list", strings.Join(t.SelfNames, "\n"))
	add("triage.mention_all", "将 @所有人 视为提到我", "", "bool", t.MentionAll)
	add("triage.mail_needs_attention", "新邮件进入「需要看」", "", "bool", t.MailNeedsAttention)
	window := t.FreshWindow
	if window == 0 {
		window = 24 * time.Hour
	}
	add("triage.fresh_window", "补录消息时限", "超过此时长的历史消息不计未读，例如 24h、30m。", "duration", durationLabel(window))
	if c.Node.Enabled {
		add("node.max_concurrent", "本机后台并发数", "0 表示不限，小刺主会话另有一个名额。", "limit", c.Node.MaxConcurrent)
		timeout := c.Node.Approval.Timeout
		if timeout == 0 {
			timeout = 30 * time.Minute
		}
		add("node.approval.timeout", "审批等待时长", "超时自动拒绝，例如 30m、1h。", "duration", durationLabel(timeout))
	}
	positive := func(key, label, hint string, n, fallback int) {
		if n <= 0 {
			n = fallback
		}
		add(key, label, hint, "number", n)
	}
	positive("team.max_subtasks", "每轮最多子任务数", "", c.Team.MaxSubtasks, 6)
	positive("team.max_rounds", "最多协作轮数", "", c.Team.MaxRounds, 3)
	positive("assistant.max_open", "同时督办的便签数", "", c.Assistant.MaxOpen, 8)
	positive("assistant.max_rework", "最多返工次数", "超过后交给你处理。", c.Assistant.MaxRework, 2)
	positive("assistant.stall_minutes", "无进展提醒（分钟）", "便签执行期间持续没有新事件时交给你处理。", c.Assistant.StallMinutes, 20)
	positive("assistant.handoff_turns", "建议换代的对话轮数", "", c.Assistant.HandoffTurns, 40)
	return result
}

func parseField(f configedit.Field, v string) (any, error) {
	invalid := fmt.Errorf("%w：%s", configedit.ErrInvalid, f.Label)
	switch f.Kind {
	case "bool":
		if v == "true" || v == "false" {
			return v == "true", nil
		}
	case "duration":
		if d, err := time.ParseDuration(v); err == nil && d > 0 {
			return v, nil
		}
	case "limit", "number":
		if n, err := strconv.Atoi(v); err == nil && n <= 1000000 && (n > 0 || n == 0 && f.Kind == "limit") {
			return n, nil
		}
	case "list", "patterns":
		items := []string{}
		for i, line := range strings.Split(v, "\n") {
			line = strings.TrimSpace(line)
			if line == "" {
				continue
			}
			if f.Kind == "patterns" {
				if _, err := regexp.Compile("(?i)" + line); err != nil {
					return nil, fmt.Errorf("%w，第 %d 行正则不合法", invalid, i+1)
				}
			}
			items = append(items, line)
		}
		return items, nil
	}
	return nil, invalid
}

// Only visit paths selected by fields(), never paths supplied directly by a client.
func assign(n *yaml.Node, path string, value any) error {
	key, rest, more := strings.Cut(path, ".")
	if n.Kind != yaml.MappingNode || n.Anchor != "" {
		return fmt.Errorf("unsupported mapping")
	}
	var child *yaml.Node
	for i := 0; i < len(n.Content); i += 2 {
		if n.Content[i].Value == key {
			child = n.Content[i+1]
			break
		}
	}
	if child == nil {
		child = &yaml.Node{Kind: yaml.MappingNode, Tag: "!!map"}
		n.Content = append(n.Content, &yaml.Node{Kind: yaml.ScalarNode, Tag: "!!str", Value: key}, child)
	}
	if more {
		return assign(child, rest, value)
	}
	if child.Anchor != "" || child.Kind == yaml.AliasNode {
		return fmt.Errorf("unsupported alias")
	}
	var next yaml.Node
	if err := next.Encode(value); err != nil {
		return err
	}
	next.HeadComment, next.LineComment, next.FootComment = child.HeadComment, child.LineComment, child.FootComment
	if next.Kind == yaml.SequenceNode {
		next.Style = yaml.FlowStyle
	}
	*child = next
	return nil
}

func patch(data []byte, c *Config, updates map[string]string) ([]byte, *Config, error) {
	var doc yaml.Node
	dec := yaml.NewDecoder(bytes.NewReader(data))
	if dec.Decode(&doc) != nil || dec.Decode(new(yaml.Node)) != io.EOF {
		return nil, nil, fmt.Errorf("expected a single YAML document")
	}
	count := 0
	for _, f := range fields(c) {
		v, ok := updates[f.Key]
		if !ok {
			continue
		}
		count++
		parsed, err := parseField(f, v)
		if err != nil {
			return nil, nil, err
		}
		if err = assign(doc.Content[0], f.Key, parsed); err != nil {
			return nil, nil, err
		}
	}
	if count != len(updates) {
		return nil, nil, configedit.ErrInvalid
	}
	var buf bytes.Buffer
	enc := yaml.NewEncoder(&buf)
	enc.SetIndent(2)
	if err := enc.Encode(&doc); err != nil {
		return nil, nil, err
	}
	if err := enc.Close(); err != nil {
		return nil, nil, err
	}
	// Avoid changing unrelated settings through YAML scalar conversions.
	var intended, actual any
	if doc.Decode(&intended) != nil || yaml.Unmarshal(buf.Bytes(), &actual) != nil || !reflect.DeepEqual(intended, actual) {
		return nil, nil, fmt.Errorf("unsafe YAML round trip")
	}
	next, err := decodeConfig(buf.Bytes(), "settings")
	return buf.Bytes(), next, err
}

// Editor keeps startup-only fields separate from the live ingestion rules.
func Editor(path string, initial *Config, apply func(*triage.Engine)) func(*configedit.Change) (configedit.Snapshot, error) {
	var mu sync.Mutex
	running := *initial
	return func(change *configedit.Change) (configedit.Snapshot, error) {
		mu.Lock()
		defer mu.Unlock()
		var result configedit.Snapshot
		data, err := os.ReadFile(path)
		if err != nil {
			return result, err
		}
		if change != nil && change.Version != configedit.Version(data) {
			return result, configedit.ErrConflict
		}
		c, err := decodeConfig(data, path)
		if err != nil {
			return result, err
		}
		if change != nil {
			data, c, err = patch(data, c, change.Values)
			if err != nil {
				return result, err
			}
			live := c.Triage
			live.Alert = running.Triage.Alert
			engine, err := triage.New(live)
			if err != nil {
				return result, configedit.ErrInvalid
			}
			if err = configedit.Replace(path, change.Version, data); err != nil {
				return result, err
			}
			for key := range change.Values {
				if strings.HasPrefix(key, "triage.") {
					apply(engine)
					running.Triage = live
					break
				}
			}
		}
		result.Version = configedit.Version(data)
		result.Fields = fields(c)
		active := map[string]string{}
		for _, f := range fields(&running) {
			active[f.Key] = f.Value
		}
		for i, f := range result.Fields {
			result.Fields[i].Pending = active[f.Key] != f.Value
		}
		return result, nil
	}
}
