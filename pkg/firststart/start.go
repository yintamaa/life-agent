// Package firststart prepares a minimal local setup. It never runs a model.
package firststart

import (
	"bytes"
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"path/filepath"
)

type Tool struct{ Command, Key, Runtime string }

func Select(name string) (Tool, error) {
	switch name {
	case "codex":
		return Tool{"codex", "codex", "codex"}, nil
	case "claude":
		return Tool{"claude", "claude_code", "claude-code"}, nil
	case "agy":
		return Tool{"agy", "agy", "agy"}, nil
	default:
		return Tool{}, fmt.Errorf("请选择 codex、claude 或 agy")
	}
}

// Config assumes that the caller has checked the repository and executable.
func Config(name, root, executable string) ([]byte, error) {
	return build(name, root, executable, "data", 7788)
}

// Profile isolates durable task state by canonical project and tool.
func Profile(name, root, executable string) (string, []byte, error) {
	id := sha256.Sum256([]byte(name + "\x00" + root))
	dir := fmt.Sprintf("data/local-%x", id[:16])
	data, err := build(name, root, executable, dir, 7791)
	return dir, data, err
}

func build(name, root, executable, dir string, port int) ([]byte, error) {
	t, err := Select(name)
	if err != nil {
		return nil, err
	}
	if !filepath.IsAbs(root) || !filepath.IsAbs(executable) || filepath.Dir(filepath.Clean(root)) == filepath.Clean(root) {
		return nil, fmt.Errorf("需要明确的项目和工具绝对路径")
	}
	project, _ := json.Marshal(root)
	command, _ := json.Marshal(executable)
	return []byte(fmt.Sprintf(`# 本机首次启动。消息、外部会话扫描和控制默认关闭。
listen: 127.0.0.1:%d
data_dir: %s
node:
  enabled: true
  name: local
  %s: {enabled: true, path: %s}
  workspaces:
    - {name: project, path: %s, worktree: true}
  outside: {disabled: true, control: false}
  max_concurrent: 2
agents:
  - {name: xiaoci, title: 小刺, node: local, workspace: project, runtime: %s}
assistant: {agent: xiaoci}
`, port, dir, t.Key, command, project, t.Runtime)), nil
}

// CheckBlank requires an exact match with a trusted installation template.
func CheckBlank(current, template []byte) error {
	if len(template) == 0 || !bytes.Equal(current, template) {
		return fmt.Errorf("已有自定义配置，未更改。请用原命令启动，在设置 → 接入指南查看步骤")
	}
	return nil
}
