package work

import (
	"context"
	"encoding/json"
	"errors"
	"maps"
	"regexp"
	"slices"
	"time"

	"github.com/yintamaa/life-agent/internal/node"
	"github.com/yintamaa/life-agent/internal/store"
	"github.com/yintamaa/life-agent/pkg/firststart"
	"github.com/yintamaa/life-agent/pkg/reasoning"
)

func (m *Manager) SetReasoning(d reasoning.Defaults) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.reasoning = maps.Clone(d)
}

func (m *Manager) reasoningDefaults() reasoning.Defaults {
	m.mu.RLock()
	defer m.mu.RUnlock()
	return m.reasoning
}

type AssistantModels struct {
	node.ModelCatalog
	Runtime         string `json:"runtime"`
	CanEffort       bool   `json:"can_effort"`
	WorkspaceEffort string `json:"workspace_effort,omitempty"`
}

// A live generation remains on its original node even after config edits.
func (m *Manager) assistantPreset(ctx context.Context) (Preset, error) {
	if t, ok := m.Main(ctx); ok && !t.Team.Retired {
		return Preset{Name: t.Agent, Node: t.Node, Runtime: t.Runtime, Workspace: t.Workspace, Model: t.Model}, nil
	}
	name, err := m.AssistantAgent(ctx)
	if err != nil {
		return Preset{}, err
	}
	p, ok := m.preset(name)
	if !ok {
		return Preset{}, errors.New("小刺的 Agent 预设不存在")
	}
	return p, nil
}

// Keep the node, workspace and identity fixed. Model defaults cannot be
// transferred across providers, even when the preset has the same name.
func (m *Manager) withRuntime(p Preset, target string) Preset {
	if target == "" || target == p.Runtime {
		return p
	}
	p.Runtime, p.Model = target, ""
	if base, ok := m.preset(p.Name); ok && base.Node == p.Node && base.Workspace == p.Workspace && base.Runtime == target {
		p.Model = base.Model
	}
	return p
}

func nativeCLI(runtime string) bool { return runtime == "t3" || runtime == "traecli" }

func assistantRuntimes(info node.Info, workspace string) []string {
	if !hasWorkspace(info, workspace) {
		return nil
	}
	var names []string
	for _, tool := range firststart.Tools() {
		runtime := tool.Runtime
		if nativeCLI(runtime) && !slices.ContainsFunc(info.Runtimes, func(r node.RuntimeInfo) bool { return r.Name == runtime && r.MainTurns && r.Available(workspace) }) {
			continue
		}
		if hasRuntime(info, runtime, workspace) {
			names = append(names, runtime)
		}
	}
	return names
}

func (m *Manager) RuntimeOptions(ctx context.Context) (string, []string) {
	runtime, names, _ := m.AssistantTools(ctx)
	return runtime, names
}

type ToolTarget struct {
	ChooseTool   bool               `json:"choose_tool,omitempty"`
	ProjectTools bool               `json:"project_tools,omitempty"`
	Node         string             `json:"node"`
	Workspace    string             `json:"workspace"`
	Local        bool               `json:"local"`
	Tools        []node.ToolInfo    `json:"tools"`
	Runtimes     []node.RuntimeInfo `json:"runtimes"`
}

func (m *Manager) AssistantTools(ctx context.Context) (string, []string, *ToolTarget) {
	p, err := m.assistantPreset(ctx)
	if err != nil {
		return "", nil, nil
	}
	l, err := m.link(p.Node)
	if err != nil {
		return p.Runtime, nil, nil
	}
	info := l.Info(ctx)
	_, local := localNode(l)
	return p.Runtime, assistantRuntimes(info, p.Workspace), &ToolTarget{
		Node: p.Node, Workspace: p.Workspace, Local: local, ProjectTools: projectAccess(l, info) == "ready", Tools: info.Tools, Runtimes: info.Runtimes,
	}
}

func (m *Manager) AssistantModels(ctx context.Context, target string) (AssistantModels, error) {
	p, err := m.assistantPreset(ctx)
	if err != nil {
		return AssistantModels{}, err
	}
	return m.modelCatalog(ctx, m.withRuntime(p, target))
}

// SessionModels uses the selected node and workspace, independent of the main session.
func (m *Manager) SessionModels(ctx context.Context, nodeName, workspace, runtime string) (AssistantModels, error) {
	return m.modelCatalog(ctx, Preset{Node: nodeName, Workspace: workspace, Runtime: runtime})
}

func (m *Manager) modelCatalog(ctx context.Context, p Preset) (AssistantModels, error) {
	l, err := m.link(p.Node)
	if err != nil {
		return AssistantModels{}, err
	}
	info := l.Info(ctx)
	if !slices.Contains(assistantRuntimes(info, p.Workspace), p.Runtime) {
		return AssistantModels{}, errors.New("此运行时在当前工作区不可用")
	}
	out := AssistantModels{Runtime: p.Runtime, CanEffort: info.Effort && !nativeCLI(p.Runtime)}
	if out.CanEffort {
		out.WorkspaceEffort = m.reasoningDefaults()[p.Runtime]
	}
	if local, ok := localNode(l); ok {
		out.ModelCatalog, err = local.ProjectModels(ctx, p.Runtime, p.Workspace)
		if err != nil {
			return AssistantModels{}, err
		}
	} else if remote, ok := l.(*remoteLink); ok && info.ModelCatalog {
		ctx, cancel := context.WithTimeout(ctx, 10*time.Second)
		defer cancel()
		method, params := "model_catalog", any(p.Runtime)
		if projectAccess(l, info) == "ready" {
			method, params = "project_models", node.LocalRequest{Workspace: p.Workspace, Runtime: p.Runtime}
		}
		raw, err := remote.callResult(ctx, method, params)
		if err != nil || json.Unmarshal(raw, &out.ModelCatalog) != nil {
			return AssistantModels{}, errors.New("无法读取远程节点模型目录，请重试")
		}
	} else if !nativeCLI(p.Runtime) {
		out.Warning = "请升级节点以获取该模型的可用思考等级"
	}
	if p.Model != "" && p.Model != out.Default {
		out.Default, out.Effort = p.Model, ""
	}
	if nativeCLI(p.Runtime) {
		return out, nil
	}
	for _, a := range m.Presets {
		if a.Runtime != p.Runtime || a.Node != p.Node || a.Model == "" {
			continue
		}
		if !slices.ContainsFunc(out.Models, func(opt node.ModelOption) bool { return opt.ID == a.Model }) {
			out.Models = append(out.Models, node.ModelOption{ID: a.Model, Name: a.Model})
		}
	}
	return out, nil
}

var modelID = regexp.MustCompile(`^[a-zA-Z0-9][a-zA-Z0-9_.:/+\[\]-]{0,127}$`)

// ValidModelID accepts an explicit model ID or an empty override for the default.
func ValidModelID(id string) bool { return id == "" || modelID.MatchString(id) }

func (m *Manager) validateChoice(ctx context.Context, c store.ModelChoice, p Preset) error {
	if nativeCLI(p.Runtime) {
		if c.Model != "" || c.Effort != "" {
			return errors.New("此工具沿用节点和原线程的模型设置")
		}
		catalog, err := m.modelCatalog(ctx, p)
		if err != nil {
			return err
		}
		if catalog.VerificationRequired {
			return errors.New(catalog.Warning)
		}
		return nil
	}
	if !ValidModelID(c.Model) {
		return errors.New("模型 ID 格式不正确")
	}
	if c.Effort == "" {
		return nil
	}
	if !reasoning.Valid(p.Runtime, c.Effort) {
		return errors.New("不支持此推理强度")
	}
	l, err := m.link(p.Node)
	if err != nil {
		return err
	}
	if local, ok := localNode(l); ok && p.Runtime == "codex" && !local.SupportsCodexEffort(orName(c.Model, p.Model), c.Effort) {
		return errors.New("所选模型不支持此推理强度，请重新选择")
	}
	if !l.Info(ctx).Effort {
		return errors.New("请升级执行节点以支持选择思考等级")
	}
	return nil
}

// Keep the queue compatible with persisted generations from before the picker.
func normalizeModels(tm *store.Team) {
	if len(tm.InboxModels) != len(tm.Inbox) {
		tm.InboxModels = slices.Repeat([]store.ModelChoice{tm.Selection}, len(tm.Inbox))
	}
}
func NextChoice(tm *store.Team) store.ModelChoice {
	if n := len(tm.InboxModels); n > 0 {
		return tm.InboxModels[n-1]
	}
	return tm.Selection
}
