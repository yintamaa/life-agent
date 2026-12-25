package node

import (
	"context"
	"errors"
	"path/filepath"
	"slices"
	"sync"

	"github.com/yintamaa/life-agent/pkg/agent"
	"github.com/yintamaa/life-agent/pkg/firststart"
)

type ToolInfo struct {
	Name  string            `json:"name"`
	State string            `json:"state"`
	Keys  map[string]string `json:"keys,omitempty"`
}

type scopedRuntime struct {
	runner agent.Runtime
	path   string
	keys   map[string]string
}

func (n *Node) runtimeConfig(name string) RuntimeConfig {
	switch name {
	case "codex":
		return n.cfg.Codex
	case "claude-code":
		return n.cfg.Claude
	case "agy":
		return n.cfg.Agy
	case "t3":
		return n.cfg.T3
	case "traecli":
		return n.cfg.Trae
	}
	return RuntimeConfig{disabled: true}
}

func (n *Node) adapter(name, path string) agent.Runtime {
	switch name {
	case "codex":
		return &agent.Codex{Path: path}
	case "claude-code":
		return &agent.ClaudeCode{Path: path, HookTimeout: n.cfg.Approval.Timeout}
	case "agy":
		return &agent.Agy{Path: path, ConfigDir: n.outside.agyDir}
	case "t3":
		return &agent.T3{Path: path, Provider: n.cfg.T3.Provider}
	case "traecli":
		return &agent.Trae{Path: path}
	}
	return nil
}

func (n *Node) grantDirectory() string {
	return filepath.Join(n.cfg.DataDir, "runtime-access")
}

func (n *Node) grant(workspace Workspace, name, path string) firststart.Grant {
	return firststart.Grant{Node: n.cfg.Name, Workspace: workspace.Name, Root: workspace.Path,
		Worktree: workspace.Worktree, Runtime: name, Executable: path, LocalKey: workspace.LocalTools[name]}
}

func (n *Node) discover(ctx context.Context, info *Info) {
	pending := make(map[string]scopedRuntime)
	c, remote := n.hub.(*Client)
	remote = remote && !c.local && !n.pairedProjects()
	for _, tool := range firststart.Tools() {
		name := tool.Runtime
		if _, configured := n.runtimes[name]; configured {
			continue
		}
		cfg := n.runtimeConfig(name)
		entry := ToolInfo{Name: name, State: "disabled"}
		if !cfg.disabled {
			path, err := tool.Find(expandHome(cfg.Path), agent.PublicTraeCandidate)
			switch {
			case errors.Is(err, firststart.ErrWrongCLI):
				entry.State = "wrong_cli"
			case err != nil:
				entry.State = "missing"
			default:
				entry.State = "detected"
				if remote {
					break
				}
				entry.Keys = make(map[string]string)
				scoped := scopedRuntime{runner: n.adapter(name, path), path: path, keys: make(map[string]string)}
				available := RuntimeInfo{Name: name, MainTurns: name == "t3" || name == "traecli"}
				for _, workspace := range n.workspaces() {
					grant := n.grant(workspace, name, path)
					key, err := grant.Key()
					if err != nil {
						continue
					}
					entry.Keys[workspace.Name] = key
					if grant.Allowed(n.grantDirectory()) {
						scoped.keys[workspace.Name] = key
						available.Workspaces = append(available.Workspaces, workspace.Name)
					}
				}
				if len(available.Workspaces) > 0 {
					pending[name] = scoped
					info.Runtimes = append(info.Runtimes, available)
				}
			}
		}
		info.Tools = append(info.Tools, entry)
	}

	// The list is complete before probing, so a slow CLI cannot hold up
	// checks of the others or change their order. Publish only after all finish.
	var checks sync.WaitGroup
	for i := range info.Runtimes {
		entry := &info.Runtimes[i]
		runner := n.runtimes[entry.Name]
		if runner == nil {
			runner = pending[entry.Name].runner
		}
		entry.Quota = "unsupported"
		if agent.SupportsQuota(runner) {
			entry.Quota = "ready"
		}
		checks.Go(func() {
			version, err := agent.Verify(ctx, runner)
			entry.Version = version
			if err != nil {
				entry.Error = err.Error()
			}
		})
	}
	checks.Wait()
	for _, entry := range info.Runtimes {
		if entry.Error != "" {
			delete(pending, entry.Name)
		}
	}
	n.scoped = pending
}

func (n *Node) activeRuntime(name string) agent.Runtime {
	n.infoMu.Lock()
	defer n.infoMu.Unlock()
	if configured := n.runtimes[name]; configured != nil {
		return configured
	}
	return n.scoped[name].runner
}

func (n *Node) runtimeFor(ctx context.Context, name, workspace string) agent.Runtime {
	info := n.Info(ctx)
	if !slices.ContainsFunc(info.Runtimes, func(rt RuntimeInfo) bool {
		return rt.Name == name && rt.Available(workspace)
	}) {
		return nil
	}
	n.infoMu.Lock()
	if configured := n.runtimes[name]; configured != nil {
		n.infoMu.Unlock()
		return configured
	}
	scoped := n.scoped[name]
	n.infoMu.Unlock()
	project, ok := n.workspace(workspace)
	if !ok || scoped.keys[workspace] == "" {
		return nil
	}
	grant := n.grant(project, name, scoped.path)
	if key, err := grant.Key(); err != nil || key != scoped.keys[workspace] || !grant.Allowed(n.grantDirectory()) {
		n.infoMu.Lock()
		n.info = nil
		n.infoMu.Unlock()
		return nil
	}
	return scoped.runner
}

func (n *Node) ProjectModels(ctx context.Context, name, workspace string) (ModelCatalog, error) {
	if n.runtimeFor(ctx, name, workspace) == nil {
		return ModelCatalog{}, errors.New("工具或工作区授权已变化，请重新检测")
	}
	return n.Models(ctx, name), nil
}

func (n *Node) ChangeTool(ctx context.Context, workspace, name, action, key string) (Info, error) {
	n.toolMu.Lock()
	defer n.toolMu.Unlock()
	if c, remote := n.hub.(*Client); remote && !c.local && !n.pairedProjects() {
		return Info{}, errors.New("远程节点的运行工具由执行电脑配置")
	}
	project, ok := n.workspace(workspace)
	tools := firststart.Tools()
	index := slices.IndexFunc(tools, func(tool firststart.Tool) bool { return tool.Runtime == name })
	refreshNode := action == "refresh" && workspace == "" && name == "" && key == ""
	if !refreshNode && ((!ok && !(action == "refresh" && workspace == "")) || index < 0) {
		return Info{}, errors.New("工具或工作区不存在，请刷新后重试")
	}
	cfg := n.runtimeConfig(name)
	if action != "refresh" {
		if err := project.checkAdded(ctx); err != nil {
			return Info{}, err
		}
		if cfg.disabled || cfg.Enabled || (action != "enable" && action != "disable") {
			return Info{}, errors.New("该工具由电脑配置管理，未更改")
		}
		path, err := tools[index].Find(expandHome(cfg.Path), agent.PublicTraeCandidate)
		if err != nil {
			return Info{}, errors.New("工具路径已变化，请重新检测")
		}
		grant := n.grant(project, name, path)
		if current, err := grant.Key(); err != nil || key == "" || key != current {
			return Info{}, errors.New("工作区或工具已变化，请重新检测后确认")
		}
		if action == "enable" {
			runner := n.adapter(name, path)
			if _, err := agent.Verify(ctx, runner); err != nil {
				return Info{}, err
			}
		}
		if err := ctx.Err(); err != nil {
			return Info{}, err
		}
		if err := grant.Set(n.grantDirectory(), key, action == "enable"); err != nil {
			return Info{}, errors.New("保存失败，请检查执行电脑的数据目录权限")
		}
	}
	n.infoMu.Lock()
	n.info = nil
	n.infoMu.Unlock()
	info := n.Info(ctx)
	if action == "enable" && !slices.ContainsFunc(info.Runtimes, func(runtime RuntimeInfo) bool {
		return runtime.Name == name && runtime.Available(workspace)
	}) {
		return Info{}, errors.New("工具状态已变化，请重新检测并核对启用状态")
	}
	return info, ctx.Err()
}
