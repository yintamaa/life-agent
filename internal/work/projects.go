package work

import (
	"context"
	"encoding/json"
	"errors"

	"github.com/yintamaa/life-agent/internal/node"
	"github.com/yintamaa/life-agent/pkg/workspace"
)

// Require both a verified attachment and a capable executor. A public hello
// cannot promote a legacy bearer connection to a paired or local link.
func projectAccess(link NodeLink, info node.Info) string {
	if _, ok := localNode(link); !ok {
		if remote, ok := link.(*remoteLink); !ok || !remote.paired {
			return "pair"
		}
	}
	if info.ProjectDisabled {
		return "disabled"
	}
	if !info.ProjectFolders {
		return "update"
	}
	return "ready"
}

func (m *Manager) projectLink(ctx context.Context, name string) (NodeLink, error) {
	link, err := m.link(name)
	if err != nil {
		return nil, err
	}
	switch projectAccess(link, link.Info(ctx)) {
	case "ready":
		return link, nil
	case "pair":
		return nil, errors.New("请先将执行电脑与这个工作台配对")
	case "disabled":
		return nil, errors.New("这台电脑未开放项目目录")
	default:
		return nil, errors.New("请在执行电脑上更新节点，空闲时完整重启后刷新列表")
	}
}

func (m *Manager) BrowseProjects(ctx context.Context, name string, request node.ProjectRequest) (workspace.Page, error) {
	link, err := m.projectLink(ctx, name)
	if err != nil {
		return workspace.Page{}, err
	}
	if local, ok := link.(LocalLink); ok {
		return local.N.BrowseProjects(ctx, request)
	}
	raw, err := link.(*remoteLink).callResult(ctx, "project_browse", request)
	if err != nil {
		return workspace.Page{}, err
	}
	var page workspace.Page
	if json.Unmarshal(raw, &page) != nil || page.Path != request.Path {
		return workspace.Page{}, errors.New("项目位置已变化，请刷新后重新选择")
	}
	return page, nil
}

func (m *Manager) RegisterProject(ctx context.Context, name string, request node.ProjectRequest, create bool) (node.Info, error) {
	link, err := m.projectLink(ctx, name)
	if err != nil {
		return node.Info{}, err
	}
	if local, ok := link.(LocalLink); ok {
		return local.N.RegisterProject(ctx, request, create)
	}
	method := "project_bind"
	if create {
		method = "project_create"
	}
	return link.(*remoteLink).projectChange(ctx, method, request)
}

func (l *remoteLink) projectChange(ctx context.Context, method string, params any) (node.Info, error) {
	return l.changeInventory(ctx, method, params, true)
}

func (l *remoteLink) changeInventory(ctx context.Context, method string, params any, project bool) (node.Info, error) {
	l.changeMu.Lock()
	defer l.changeMu.Unlock()
	l.mu.Lock()
	revision := l.infoRevision
	l.mu.Unlock()
	raw, err := l.callResult(ctx, method, params)
	if err != nil {
		return node.Info{}, err
	}
	var info node.Info
	if json.Unmarshal(raw, &info) != nil || info.Name != l.name || project && !info.ProjectFolders {
		return node.Info{}, errors.New("操作未确认，请刷新列表后重试。")
	}
	l.mu.Lock()
	// Older clients return the updated inventory only in the RPC reply.
	// Never overwrite a newer, separately published snapshot.
	if l.infoRevision == revision {
		l.info = info
	}
	l.mu.Unlock()
	return info, nil
}

// ChooseTool uses the same verified connection for checking and applying a
// scoped selection. Never re-resolve a node name to a different connection.
func (m *Manager) ChooseTool(ctx context.Context, name, workspace, runtime, action, key string) (node.Info, error) {
	link, err := m.projectLink(ctx, name)
	if err != nil || workspace == "" || (action != "enable" && action != "refresh") {
		return node.Info{}, ErrProjectSelection
	}
	return m.changeTool(ctx, link, name, workspace, runtime, action, key)
}

var ErrProjectSelection = errors.New("请在执行电脑上管理工具，或先为这台手机开启管理权限")
