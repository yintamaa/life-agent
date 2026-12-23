// Package firststart prepares a minimal local setup. It never runs a model.
package firststart

import (
	"bytes"
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"path/filepath"
	"strings"
)

type Tool struct{ Command, Key, Runtime, Title string }

const (
	defaultLimit = "  max_concurrent: 20\n"
	// Enable supported native controls and history on this Hub only.
	defaultOutside = "  outside: {disabled: false, live_only: false, control: true, local_only: true}\n"
	localHeader    = "# 本机首次启动。显示外部会话历史，支持直连的原窗口沿用原进程权限。消息渠道默认关闭。\n"
)

func Tools() []Tool {
	return []Tool{
		{"codex", "codex", "codex", "Codex"},
		{"claude", "claude_code", "claude-code", "Claude Code"},
		{"agy", "agy", "agy", "Antigravity CLI"},
		{"t3", "t3", "t3", "T3 Code"},
		{"traecli", "traecli", "traecli", "TRAE CLI"},
	}
}

func Select(name string) (Tool, error) {
	for _, tool := range Tools() {
		if tool.Command == name {
			return tool, nil
		}
	}
	return Tool{}, fmt.Errorf("请选择 codex、claude、agy、t3 或 traecli")
}

// Config assumes that the caller has checked the repository and executable.
func Config(name, root, executable string) ([]byte, error) {
	return ConfigWithModel(name, root, executable, "")
}

func ConfigWithModel(name, root, executable, model string) ([]byte, error) {
	return build(name, root, executable, "data", 7788, model)
}

// Profile isolates durable task state by canonical project and tool.
func Profile(name, root, executable string) (string, []byte, error) {
	return ProfileWithModel(name, root, executable, "")
}

func ProfileWithModel(name, root, executable, model string) (string, []byte, error) {
	id := sha256.Sum256([]byte(name + "\x00" + root))
	dir := fmt.Sprintf("data/local-%x", id[:16])
	data, err := build(name, root, executable, dir, 7791, model)
	return dir, data, err
}

func build(name, root, executable, dir string, port int, model string) ([]byte, error) {
	t, err := Select(name)
	if err != nil {
		return nil, err
	}
	if !filepath.IsAbs(root) || !filepath.IsAbs(executable) || filepath.Dir(filepath.Clean(root)) == filepath.Clean(root) {
		return nil, fmt.Errorf("需要明确的项目和工具绝对路径")
	}
	project, _ := json.Marshal(root)
	command, _ := json.Marshal(executable)
	model = strings.TrimSpace(model)
	if (name == "t3") != (model != "") {
		return nil, fmt.Errorf("仅 T3 Code 需要指定 -t3-model，填写 T3 中已启用的 Codex 模型 ID")
	}
	extra := ""
	if name == "t3" {
		m, _ := json.Marshal(model)
		extra = ", provider: codex, model: " + string(m)
	}
	data := localHeader + fmt.Sprintf(`listen: 127.0.0.1:%d
data_dir: %s
node:
  enabled: true
  name: local
  %s: {enabled: true, path: %s%s}
  workspaces:
    - {name: project, path: %s, worktree: true}
`, port, dir, t.Key, command, extra, project)
	data += defaultOutside + defaultLimit
	data += fmt.Sprintf(`agents:
  - {name: xiaoci, title: 小刺, node: local, workspace: project, runtime: %s}
assistant: {agent: xiaoci}
`, t.Runtime)
	return []byte(data), nil
}

func MatchesProfile(current, generated []byte) bool {
	for _, candidate := range profileTemplates(generated) {
		if matchesLimit(current, candidate) {
			return true
		}
	}
	return false
}

func matchesLimit(current, generated []byte) bool {
	return bytes.Equal(current, generated) || bytes.Equal(current,
		bytes.Replace(generated, []byte(defaultLimit), []byte("  max_concurrent: 2\n"), 1))
}

// Match each historical header and scope as a pair. Never broaden an old
// project's permissions when reopening it or adding its main session.
func profileTemplates(generated []byte) [][]byte {
	templates := [][]byte{generated}
	if !bytes.HasPrefix(generated, []byte(localHeader)) || !bytes.Contains(generated, []byte(defaultOutside)) {
		return templates
	}
	for _, old := range []struct{ header, outside string }{
		{"# 本机首次启动。只读显示活跃的原窗口，消息渠道默认关闭。\n", "  outside: {disabled: false, live_only: true, control: false, local_only: true}\n"},
		{"# 本机首次启动。消息、外部会话扫描和控制默认关闭。\n", "  outside: {disabled: true, control: false}\n"},
	} {
		candidate := bytes.Replace(generated, []byte(localHeader), []byte(old.header), 1)
		templates = append(templates, bytes.Replace(candidate, []byte(defaultOutside), []byte(old.outside), 1))
	}
	return templates
}

// PreviousProfile recognizes the exact task-only profile emitted before
// native main sessions. Never accept edits to paths, options or scope.
func PreviousProfile(name string, current, generated []byte) bool {
	_, ok := UpgradeProfile(name, current, generated)
	return ok
}

// UpgradeProfile keeps the original visibility of a task-only profile.
func UpgradeProfile(name string, current, generated []byte) ([]byte, bool) {
	if name != "t3" && name != "traecli" {
		return nil, false
	}
	for _, candidate := range profileTemplates(generated) {
		if i := bytes.Index(candidate, []byte("\nagents:\n")); i >= 0 && matchesLimit(current, candidate[:i+1]) {
			return candidate, true
		}
	}
	return nil, false
}

// CheckBlank requires an exact match with a trusted installation template.
func CheckBlank(current, template []byte) error {
	if len(template) > 0 {
		if bytes.Equal(current, template) {
			return nil
		}
		switch fmt.Sprintf("%x", sha256.Sum256(current)) {
		case "38f11163df79d1dfd7aff20d76231cd3a3bf10f7c96701515e1323f7d5282540",
			"637b1be7984a8ee8c0cdf8a8eb28ded2552af765d48218949b52e1c444e4c02f",
			"ddfc6bbcc867f3287e41ecaedbe9f5b9be841711d86f07a45332587632ded4f6",
			"d54b8c8a134f699308ab99b13cf0932895d9ed0151a6844c5515368ea247fb52",
			"b6ed3b5b62b8a523cddd3e03bcd589b9d0f40286688be36758d3ea3f8e380c27",
			"7c2fd29f64aadb25522ca0b8063fff37939948f59d76031dbb4aaaf66f1a1849":
			return nil
		}
	}
	return fmt.Errorf("已有自定义配置，未更改。请用原命令启动，在「设置 → 配置说明」查看步骤")
}
