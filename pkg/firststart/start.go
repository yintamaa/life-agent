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

type Tool struct{ Command, Key, Runtime string }

func Select(name string) (Tool, error) {
	switch name {
	case "codex":
		return Tool{"codex", "codex", "codex"}, nil
	case "claude":
		return Tool{"claude", "claude_code", "claude-code"}, nil
	case "t3", "traecli":
		return Tool{name, name, name}, nil
	case "agy":
		return Tool{"agy", "agy", "agy"}, nil
	default:
		return Tool{}, fmt.Errorf("请选择 codex、claude、agy、t3 或 traecli")
	}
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
	data := fmt.Sprintf(`# 本机首次启动。消息、外部会话扫描和控制默认关闭。
listen: 127.0.0.1:%d
data_dir: %s
node:
  enabled: true
  name: local
  %s: {enabled: true, path: %s%s}
  workspaces:
    - {name: project, path: %s, worktree: true}
  outside: {disabled: true, control: false}
  max_concurrent: 2
`, port, dir, t.Key, command, extra, project)
	data += fmt.Sprintf(`agents:
  - {name: xiaoci, title: 小刺, node: local, workspace: project, runtime: %s}
assistant: {agent: xiaoci}
`, t.Runtime)
	return []byte(data), nil
}

// PreviousProfile recognizes the exact task-only profile emitted before
// native main sessions. Never accept edits to paths, options or scope.
func PreviousProfile(name string, current, generated []byte) bool {
	if name != "t3" && name != "traecli" {
		return false
	}
	prefix, _, ok := bytes.Cut(generated, []byte("\nagents:\n"))
	return ok && bytes.Equal(current, append(bytes.Clone(prefix), '\n'))
}

// CheckBlank requires an exact match with a trusted installation template.
func CheckBlank(current, template []byte) error {
	// The last shipped blank config disabled the node. Continue to allow
	// opening a separate project without rewriting the old configuration.
	const previous = "d54b8c8a134f699308ab99b13cf0932895d9ed0151a6844c5515368ea247fb52"
	if len(template) == 0 || (!bytes.Equal(current, template) && fmt.Sprintf("%x", sha256.Sum256(current)) != previous) {
		return fmt.Errorf("已有自定义配置，未更改。请用原命令启动，在「设置 → 配置说明」查看步骤")
	}
	return nil
}
