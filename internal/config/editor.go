package config

import (
	"bytes"
	"fmt"
	"io"
	"maps"
	"os"
	"reflect"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/yintamaa/life-agent/internal/triage"
	"github.com/yintamaa/life-agent/pkg/configedit"
	"github.com/yintamaa/life-agent/pkg/firststart"
	"github.com/yintamaa/life-agent/pkg/reasoning"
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
	labels := map[string]string{"codex": "Codex", "claude-code": "Claude Code", "agy": "Antigravity CLI"}
	for _, tool := range firststart.Tools() {
		levels := reasoning.Levels(tool.Runtime)
		if len(levels) == 0 {
			continue
		}
		label := labels[tool.Runtime]
		if label == "" {
			label = tool.Runtime
		}
		result = append(result, configedit.Field{
			Key: "reasoning." + tool.Runtime, Label: label, Group: "reasoning", Kind: "choice",
			Value: c.Reasoning[tool.Runtime], Options: append([]string{""}, levels...),
		})
	}
	add("device.enabled", "接收 Android 手机消息", "开启后，工作台会保存已配对手机上传的短信和通知，包括之前排队等待上传的内容。手机端仍需单独选择来源并授权。关闭后保留已收消息。", "bool", c.Device.Enabled)
	t := c.Triage
	add("triage.vip", "重要联系人", "这些联系人发来的消息会进入「需要看」。每行填一个昵称或关键词。", "list", strings.Join(t.VIP, "\n"))
	add("triage.mute_patterns", "静音会话", "每行填一个会话标题关键词或正则表达式。匹配后只计未读，重要联系人也会静音。", "patterns", strings.Join(t.MutePatterns, "\n"))
	add("triage.self_names", "我的昵称", "用来识别消息里的 @我。每行填一个昵称，省略 @。", "list", strings.Join(t.SelfNames, "\n"))
	add("triage.mention_all", "把 @所有人 算作 @我", "", "bool", t.MentionAll)
	add("triage.mail_needs_attention", "新邮件进入「需要看」", "", "bool", t.MailNeedsAttention)
	window := t.FreshWindow
	if window == 0 {
		window = 24 * time.Hour
	}
	add("triage.fresh_window", "历史消息的未读时限", "首次同步时，更早的消息不计入未读。", "duration", durationLabel(window))
	if c.Node.Enabled {
		add("node.max_concurrent", "同时运行的任务数", "只计算后台任务，填 0 表示不限。小刺的主对话不占名额。", "limit", c.Node.MaxConcurrent)
		timeout := c.Node.Approval.Timeout
		if timeout == 0 {
			timeout = 30 * time.Minute
		}
		add("node.approval.timeout", "审批等待时长", "超过这个时间仍未审批，工作台会自动拒绝请求。", "duration", durationLabel(timeout))
	}
	positive := func(key, label, hint string, n, fallback int) {
		if n <= 0 {
			n = fallback
		}
		add(key, label, hint, "number", n)
	}
	positive("team.max_subtasks", "每轮最多分派的子任务数", "", c.Team.MaxSubtasks, 6)
	positive("team.max_rounds", "最多协作轮数", "", c.Team.MaxRounds, 3)
	positive("assistant.max_open", "同时跟进的便签数", "", c.Assistant.MaxOpen, 8)
	positive("assistant.max_rework", "最多返工次数", "达到上限仍未通过验收时，小刺会交给你处理。", c.Assistant.MaxRework, 2)
	positive("assistant.stall_minutes", "无进展提醒（分钟）", "便签执行期间，超过这个时间没有进展就交给你处理。", c.Assistant.StallMinutes, 20)
	positive("assistant.handoff_turns", "建议交接的对话轮数", "达到这个轮数后，小刺会建议开启新对话，并保留便签。", c.Assistant.HandoffTurns, 40)
	return result
}

func parseField(f configedit.Field, v string) (any, error) {
	invalid := fmt.Errorf("%w：%s", configedit.ErrInvalid, f.Label)
	switch f.Kind {
	case "choice":
		if slices.Contains(f.Options, v) {
			return v, nil
		}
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

// Live applies changes after the config file has been replaced successfully.
type Live struct {
	Triage    func(*triage.Engine)
	Reasoning func(reasoning.Defaults)
	// A nil result identifies an older node that needs a complete restart.
	Node func(reload bool) *NodeValues
}

type NodeValues struct {
	MaxConcurrent   int
	ApprovalTimeout time.Duration
	Ready           bool
}

func Editor(path string, initial *Config, apply Live) func(*configedit.Change) (configedit.Snapshot, error) {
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
			// Don't activate unrelated changes made directly on disk.
			var defaults reasoning.Defaults
			updateTriage := false
			for key := range change.Values {
				if strings.HasPrefix(key, "triage.") {
					updateTriage = true
				}
				if runtime, ok := strings.CutPrefix(key, "reasoning."); ok {
					if defaults == nil {
						defaults = make(reasoning.Defaults)
						maps.Copy(defaults, running.Reasoning)
					}
					defaults[runtime] = c.Reasoning[runtime]
				}
			}
			if updateTriage && apply.Triage != nil {
				apply.Triage(engine)
				running.Triage = live
			}
			if defaults != nil && apply.Reasoning != nil {
				apply.Reasoning(defaults)
				running.Reasoning = defaults
			}
		}
		result.Version = configedit.Version(data)
		result.Fields = fields(c)
		var actual *NodeValues
		if apply.Node != nil && c.Node.Enabled {
			reload := false
			if change != nil {
				for key := range change.Values {
					reload = reload || strings.HasPrefix(key, "node.")
				}
			}
			actual = apply.Node(reload)
			if actual != nil && actual.Ready {
				running.Node.MaxConcurrent = actual.MaxConcurrent
				running.Node.Approval.Timeout = actual.ApprovalTimeout
			}
		}
		active := map[string]string{}
		for _, f := range fields(&running) {
			active[f.Key] = f.Value
		}
		for i, f := range result.Fields {
			result.Fields[i].Pending = active[f.Key] != f.Value
			if f.Group == "node" && actual != nil {
				result.Fields[i].Live = true
				result.Fields[i].Pending = !actual.Ready || result.Fields[i].Pending
			}
		}
		return result, nil
	}
}
