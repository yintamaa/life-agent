package node

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"slices"
	"time"

	"github.com/yintamaa/life-agent/pkg/workspace"
)

// ProjectFolders controls the selection offered by this computer. An empty
// configuration needs no setup, even when there are no existing workspaces.
type ProjectFolders struct {
	Disabled bool     `yaml:"disabled,omitempty"`
	Roots    []string `yaml:"roots,omitempty"`
}

// ForPairedHub is used after pairlink has selected a verified Hub identity.
// Its local tool pins, registrations, worker state and projects stay separate.
func (cfg Config) ForPairedHub(id string) Config {
	if cfg.DataDir == "" {
		cfg.DataDir = "data"
	}
	cfg.pairBase = cfg.DataDir
	cfg.DataDir = filepath.Join(cfg.DataDir, "hubs", id)
	cfg.Workspaces = slices.Clone(cfg.Workspaces)
	for i := range cfg.Workspaces {
		cfg.Workspaces[i].LocalTools = nil
	}
	return cfg
}

func (n *Node) pairedProjects() bool {
	return n.cfg.pairBase != "" && !n.cfg.ProjectFolders.Disabled
}

func (n *Node) projectAccess() bool {
	c, ok := n.hub.(*Client)
	return ok && (c.local || n.pairedProjects()) && !n.cfg.ProjectFolders.Disabled && n.localWorkspaces.Load() != nil
}

// The private area is always specific to this Hub. Never infer authority to
// browse a checkout's siblings, the home folder, or a worktree's original.
func (n *Node) projectDirectories(prepare bool) (workspace.Folders, error) {
	var result workspace.Folders
	state := expandHome(n.cfg.DataDir)
	if n.cfg.pairBase != "" {
		state = expandHome(n.cfg.pairBase)
	}
	resolve := func(path string) (string, error) {
		abs, err := filepath.Abs(path)
		if err != nil {
			return "", err
		}
		return filepath.EvalSymlinks(abs)
	}
	protected, err := resolve(state)
	if err != nil {
		return result, errors.New("执行电脑的数据目录不可用，请检查磁盘后重试")
	}
	result.Protected = []string{protected}
	data, err := resolve(expandHome(n.cfg.DataDir))
	if err != nil {
		return result, errors.New("执行电脑的工作台目录不可用，请检查磁盘后重试")
	}
	managed := filepath.Join(data, "projects")
	if prepare {
		if err := os.Mkdir(managed, 0700); err != nil && !errors.Is(err, os.ErrExist) {
			return result, errors.New("无法准备项目目录，请检查执行电脑的磁盘和写入权限")
		}
	}
	if info, err := os.Lstat(managed); err == nil && info.IsDir() {
		result.Roots = append(result.Roots, workspace.Folder{Name: "projects", Path: managed, Container: true})
	} else if prepare {
		return result, errors.New("项目目录不可用，请检查执行电脑的 projects 文件夹")
	}
	paths := slices.Clone(n.cfg.ProjectFolders.Roots)
	if len(paths) == 0 {
		for _, ws := range n.cfg.Workspaces {
			if !ws.Worktree {
				paths = append(paths, ws.Path)
			}
		}
	}
	for _, path := range paths {
		path = expandHome(path)
		if !filepath.IsAbs(path) {
			continue
		}
		p, err := workspace.Inspect(context.Background(), path, false)
		if fi, statErr := os.Lstat(filepath.Clean(path)); err != nil || statErr != nil || !fi.IsDir() {
			continue
		}
		if !slices.ContainsFunc(result.Roots, func(root workspace.Folder) bool { return root.Path == p.Path }) {
			result.Roots = append(result.Roots, workspace.Folder{Name: p.Name, Path: p.Path})
		}
	}
	return result, nil
}

type ProjectRequest struct {
	Path     string `json:"path"`
	Name     string `json:"name,omitempty"`
	Worktree bool   `json:"worktree,omitempty"`
	After    string `json:"after,omitempty"`
}

func (n *Node) BrowseProjects(ctx context.Context, q ProjectRequest) (workspace.Page, error) {
	if !n.projectAccess() {
		return workspace.Page{}, errors.New("这台电脑未开放项目目录")
	}
	dirs, err := n.projectDirectories(true)
	if err != nil {
		return workspace.Page{}, err
	}
	return dirs.Browse(ctx, q.Path, q.After)
}

func (n *Node) RegisterProject(ctx context.Context, q ProjectRequest, create bool) (Info, error) {
	n.toolMu.Lock()
	defer n.toolMu.Unlock()
	if !n.projectAccess() {
		return Info{}, errors.New("这台电脑未开放项目目录")
	}
	if !workspace.ValidName(q.Name) || q.Path == "" || create && q.Worktree {
		return Info{}, errors.New("请选择项目位置并填写有效的工作区名称。新项目使用原目录。")
	}
	dirs, err := n.projectDirectories(true)
	if err != nil {
		return Info{}, err
	}
	path := q.Path
	if create {
		path = filepath.Join(path, q.Name)
	}
	active := configuredWorkspaces(n.workspaces())
	registry := NewWorkspaceRegistry(n.Name(), n.cfg.DataDir)
	pending, err := registry.registrations(active)
	if err != nil {
		return Info{}, errors.New("无法核对工作区，请检查执行电脑的数据目录")
	}
	for _, other := range pending {
		if other.Name == q.Name {
			return Info{}, errors.New("已保存同名工作区，请检查原目录或换一个名称")
		}
	}
	if current, exists := n.workspace(q.Name); exists {
		if current.Path != path || current.Worktree != q.Worktree {
			return Info{}, errors.New("已存在同名工作区，请换一个名称")
		}
		// A retry after a lost response selects the exact committed result.
		if err := dirs.Check(path); err != nil {
			return Info{}, err
		}
		return n.Info(ctx), current.checkAdded(ctx)
	}
	if create {
		if _, err = dirs.Create(ctx, q.Path, q.Name); err != nil {
			return Info{}, err
		}
	} else if err = dirs.Check(path); err != nil {
		return Info{}, err
	}
	p := workspace.Project{Name: q.Name, Location: workspace.Location{Path: path, Worktree: q.Worktree}}
	if err := registry.add(ctx, active, p, true); err != nil {
		if create {
			return Info{}, errors.New("文件夹已创建，工作区未确认。请刷新后选择已有文件夹继续。")
		}
		return Info{}, err
	}
	if err := n.loadWorkspaces(); err != nil {
		return Info{}, err
	}
	if _, ok := n.workspace(q.Name); !ok {
		return Info{}, errors.New("项目位置已变化，请刷新后重新选择")
	}
	return n.Info(ctx), ctx.Err()
}

func changesProjects(method string) bool {
	switch method {
	case "local_workspace", "local_tool", "project_bind", "project_create", "project_tool":
		return true
	}
	return false
}

// Keep this protocol separate from local_* (which includes privileges such
// as arbitrary absolute-path registration and control of original windows).
func (c *Client) handleProject(ctx context.Context, f Frame) (any, error) {
	if c.node == nil || !c.node.projectAccess() {
		return nil, errors.New("这台电脑未开放项目目录")
	}
	ctx, cancel := context.WithTimeout(ctx, 45*time.Second)
	defer cancel()
	if f.Method == "project_tool" || f.Method == "project_models" {
		var q LocalRequest
		if err := json.Unmarshal(f.Params, &q); err != nil {
			return nil, err
		}
		if f.Method == "project_models" {
			return c.node.ProjectModels(ctx, q.Runtime, q.Workspace)
		}
		return c.node.ChangeTool(ctx, q.Workspace, q.Runtime, q.Action, q.Key)
	}
	var q ProjectRequest
	if err := json.Unmarshal(f.Params, &q); err != nil {
		return nil, err
	}
	if f.Method == "project_browse" {
		return c.node.BrowseProjects(ctx, q)
	}
	return c.node.RegisterProject(ctx, q, f.Method == "project_create")
}
