package firststart

import (
	"encoding/json"
	"errors"
	"fmt"
	"path/filepath"
	"strings"
	"unicode/utf8"
)

// SourceConfig binds the local node to a single validated checkout. Pin only
// executables present at installation. The node still has to verify them before
// use. A replacement, another workspace or a remote hub gets no implicit access.
func SourceConfig(root string, find func(Tool) (string, error)) ([]byte, error) {
	if !filepath.IsAbs(root) || filepath.Clean(root) != root || filepath.Dir(root) == root || !utf8.ValidString(root) {
		return nil, errors.New("需要已确认的 Git 项目根目录")
	}
	name := filepath.Base(root)
	if strings.TrimSpace(name) == "" {
		return nil, errors.New("项目目录名不能为空")
	}
	pins := map[string]string{}
	primary := ""
	for _, tool := range Tools() {
		path, err := find(tool)
		if err != nil {
			continue
		}
		grant := Grant{Node: "local", Workspace: name, Worktree: true, Root: root, Runtime: tool.Runtime, Executable: path}
		key, err := grant.Key()
		if err != nil {
			continue
		}
		pins[tool.Runtime] = key
		if primary == "" {
			primary = tool.Runtime
		}
	}
	if primary == "" {
		primary = "codex"
	}
	project, _ := json.Marshal(root)
	workspace, _ := json.Marshal(name)
	tools, _ := json.Marshal(pins)
	return []byte(fmt.Sprintf(`# 源码工作台。local_tools 只记录首次发现的项目外命令指纹，启动时逐项验证。
listen: 127.0.0.1:7788
data_dir: data
node:
  enabled: true
  name: local
  workspaces:
    - name: %s
      path: %s
      worktree: true
      local_tools: %s
  outside: {disabled: true, control: false}
%sagents:
  - {name: xiaoci, title: 小刺, node: local, workspace: %s, runtime: %s}
assistant: {agent: xiaoci}
`, workspace, project, tools, defaultLimit, workspace, primary)), nil
}
