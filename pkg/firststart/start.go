// Package firststart prepares a minimal local setup. It never runs a model.
package firststart

import (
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
listen: 127.0.0.1:7788
data_dir: data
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
`, t.Key, command, project, t.Runtime)), nil
}
