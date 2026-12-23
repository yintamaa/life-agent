package node

import (
	"context"
	"database/sql"
	"errors"
	"net/url"
	"os"
	"path/filepath"
	"slices"
	"sync"

	"github.com/yintamaa/life-agent/pkg/workspace"
)

// Keep an immutable snapshot. Scanners, running turns and reconnects can read
// it while the private link publishes an addition. Configured workspaces are
// also used by remote clients and must never receive these local additions.
func (n *Node) workspaces() []Workspace {
	if list := n.localWorkspaces.Load(); list != nil {
		return *list
	}
	return n.cfg.Workspaces
}

// WorkspaceRegistry belongs to one local installation. A freshly updated
// Hub can save a local user's choice for its previous-generation executor.
// These entries must stay separate from advertised, executable workspaces
// until the private node itself loads them.
type WorkspaceRegistry struct {
	name, dir string
	mu        sync.Mutex
}

func NewWorkspaceRegistry(name, dataDir string) *WorkspaceRegistry {
	return &WorkspaceRegistry{name: name, dir: filepath.Join(expandHome(dataDir), "runtime-access")}
}

func (r *WorkspaceRegistry) For(name string) bool {
	return r != nil && name != "" && r.name == name
}

func (r *WorkspaceRegistry) open() (*sql.DB, error) {
	dir, err := filepath.Abs(r.dir)
	if err != nil {
		return nil, err
	}
	if err := os.MkdirAll(dir, 0700); err != nil {
		return nil, err
	}
	if info, err := os.Lstat(dir); err != nil || !info.IsDir() {
		return nil, errors.New("本机工作区授权目录不可用")
	}
	file := filepath.Join(dir, "workspaces.db")
	if info, err := os.Lstat(file); !errors.Is(err, os.ErrNotExist) && (err != nil || !info.Mode().IsRegular()) {
		return nil, errors.New("本机工作区授权记录不可用")
	}
	u := url.URL{Scheme: "file", Path: filepath.ToSlash(file), RawQuery: "_pragma=busy_timeout(5000)"}
	db, err := sql.Open("sqlite", u.String())
	if err != nil {
		return nil, err
	}
	if _, err := db.Exec(`CREATE TABLE IF NOT EXISTS local_workspaces (
		node TEXT NOT NULL, name TEXT NOT NULL, path TEXT NOT NULL, worktree INTEGER NOT NULL,
		PRIMARY KEY (node, name), UNIQUE (node, path, worktree))`); err != nil {
		db.Close()
		return nil, err
	}
	return db, nil
}

func (r *WorkspaceRegistry) Pending(active []WorkspaceInfo) ([]workspace.Project, error) {
	if _, err := os.Lstat(filepath.Join(r.dir, "workspaces.db")); errors.Is(err, os.ErrNotExist) {
		return nil, nil
	}
	db, err := r.open()
	if err != nil {
		return nil, err
	}
	defer db.Close()
	rows, err := db.Query(`SELECT name,path,worktree FROM local_workspaces WHERE node=? ORDER BY rowid`, r.name)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var list []workspace.Project
	for rows.Next() {
		var p workspace.Project
		if err := rows.Scan(&p.Name, &p.Path, &p.Worktree); err != nil {
			return nil, err
		}
		if !workspace.ValidName(p.Name) || !filepath.IsAbs(p.Path) {
			return nil, errors.New("本机工作区记录无效，请检查节点数据")
		}
		if i := slices.IndexFunc(active, func(w WorkspaceInfo) bool { return w.Name == p.Name }); i >= 0 {
			// A later config can take ownership of an identical registration.
			// Never redirect an existing session to a different checkout.
			if !p.Matches(active[i].Path, active[i].Worktree) {
				return nil, errors.New("配置文件与已添加的工作区重名，请更改配置中的工作区名称")
			}
			continue
		}
		list = append(list, p)
	}
	return list, rows.Err()
}

func (r *WorkspaceRegistry) Add(ctx context.Context, active []WorkspaceInfo, p workspace.Project) error {
	r.mu.Lock()
	defer r.mu.Unlock()
	if err := p.Check(ctx); err != nil {
		return err
	}
	pending, err := r.Pending(active)
	if err != nil {
		return errors.New("未能读取已保存的工作区，请检查本机节点数据目录")
	}
	for _, w := range active {
		pending = append(pending, workspace.Project{Name: w.Name, Location: workspace.Location{Path: w.Path, Worktree: w.Worktree}})
	}
	for _, w := range pending {
		if p.Name == w.Name {
			if p.Location == w.Location {
				return nil
			}
			return errors.New("已存在同名工作区，请换一个名称")
		}
		if p.Location == w.Location {
			return errors.New("这个文件夹已接入，请刷新列表后选择已有工作区")
		}
	}
	db, err := r.open()
	if err == nil {
		defer db.Close()
		_, err = db.ExecContext(ctx, `INSERT INTO local_workspaces(node,name,path,worktree) VALUES(?,?,?,?)`, r.name, p.Name, p.Path, p.Worktree)
	}
	if err != nil {
		return errors.New("未能保存工作区，请刷新列表并检查本机节点数据目录")
	}
	return nil
}

func configuredWorkspaces(list []Workspace) []WorkspaceInfo {
	items := make([]WorkspaceInfo, len(list))
	for i, w := range list {
		items[i] = WorkspaceInfo{Name: w.Name, Path: w.Path, Worktree: w.Worktree}
	}
	return items
}

func (n *Node) loadWorkspaces() error {
	list := slices.Clone(n.cfg.Workspaces)
	saved, err := NewWorkspaceRegistry(n.Name(), n.cfg.DataDir).Pending(configuredWorkspaces(list))
	if err != nil {
		return err
	}
	for _, p := range saved {
		// LocalTools is intentionally empty. Only explicitly enabled global
		// tools can run without an additional project-specific approval.
		list = append(list, Workspace{Name: p.Name, Path: p.Path, Worktree: p.Worktree, added: true})
	}
	n.infoMu.Lock()
	defer n.infoMu.Unlock()
	n.localWorkspaces.Store(&list)
	n.info = nil
	return nil
}

func (n *Node) AddWorkspace(ctx context.Context, p workspace.Project) (Info, error) {
	n.toolMu.Lock()
	defer n.toolMu.Unlock()
	c, ok := n.hub.(*Client)
	if !ok || !c.local || n.localWorkspaces.Load() == nil {
		return Info{}, errors.New("请在本机工作台添加工作区")
	}
	if err := NewWorkspaceRegistry(n.Name(), n.cfg.DataDir).Add(ctx, configuredWorkspaces(n.workspaces()), p); err != nil {
		return Info{}, err
	}
	if err := n.loadWorkspaces(); err != nil {
		return Info{}, err
	}
	return n.Info(ctx), ctx.Err()
}

func (ws Workspace) checkAdded(ctx context.Context) error {
	if !ws.added {
		return nil
	}
	p := workspace.Project{Name: ws.Name, Location: workspace.Location{Path: ws.Path, Worktree: ws.Worktree}}
	return p.Check(ctx)
}
