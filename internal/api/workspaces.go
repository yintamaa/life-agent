package api

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"os/exec"
	"runtime"
	"strings"
	"time"

	"github.com/yintamaa/life-agent/internal/node"
	"github.com/yintamaa/life-agent/internal/work"
	"github.com/yintamaa/life-agent/pkg/workspace"
)

// Managing a paired device or enabling a tool on an existing project does not
// grant access to other folders. Only the Hub computer can add one locally.
func (s *Server) workspaceAccess(r *http.Request, status *work.NodeStatus) string {
	if !status.Local || !status.Online || status.Info == nil || isPhone(r) ||
		UserFrom(r.Context()) != "local" || !directLocalRequest(r) {
		return ""
	}
	if !status.Info.LocalWorkspaces {
		if !s.WorkspaceRegistry.For(status.Name) {
			return "restart"
		}
		pending, err := s.WorkspaceRegistry.Pending(status.Info.Workspaces)
		if err != nil {
			return "restart"
		}
		status.WorkspaceRestart = true
		status.PendingWorkspaces = pending
	}
	if runtime.GOOS == "darwin" {
		return "picker"
	}
	return "path"
}

func (s *Server) changeWorkspace(w http.ResponseWriter, r *http.Request) {
	if !s.workOK(w) {
		return
	}
	if isPhone(r) || !canManageTools(r) || r.Header.Get("Origin") == "" || r.Header.Get("Sec-Fetch-Site") != "same-origin" {
		writeErr(w, 403, "请在运行工作台的电脑上添加工作区")
		return
	}
	var q struct {
		Node         string `json:"node"`
		Action       string `json:"action"`
		Name         string `json:"name"`
		Path         string `json:"path"`
		Worktree     *bool  `json:"worktree"`
		AfterRestart bool   `json:"after_restart"`
	}
	decoder := json.NewDecoder(http.MaxBytesReader(w, r.Body, 8192))
	decoder.DisallowUnknownFields()
	if decoder.Decode(&q) != nil || decoder.Decode(new(any)) != io.EOF || (q.Action != "pick" && q.Worktree == nil) {
		writeErr(w, 400, "工作区请求无效")
		return
	}
	var target work.NodeStatus
	for _, status := range s.Work.Nodes(r.Context()) {
		if status.Name == q.Node {
			target = status
			target.WorkspaceAccess = s.workspaceAccess(r, &target)
			break
		}
	}
	if target.WorkspaceAccess == "" {
		writeErr(w, 403, "请在已连接的本机节点上添加工作区")
		return
	}
	if target.WorkspaceAccess == "restart" {
		writeErr(w, 409, "请在执行电脑上更新并完整重启工作台，再添加工作区")
		return
	}
	switch q.Action {
	case "pick":
		if target.WorkspaceAccess != "picker" {
			writeErr(w, 400, "请手动填写文件夹路径")
			return
		}
		path, err := pickFolder(r.Context())
		if err != nil {
			writeErr(w, 409, err.Error())
			return
		}
		writeJSON(w, map[string]string{"path": path})
	case "inspect":
		ctx, cancel := context.WithTimeout(r.Context(), 10*time.Second)
		defer cancel()
		p, err := workspace.Inspect(ctx, node.ExpandHome(q.Path), *q.Worktree)
		if err != nil {
			writeErr(w, 400, err.Error())
			return
		}
		writeJSON(w, p)
	case "add":
		project := workspace.Project{Name: q.Name, Location: workspace.Location{Path: q.Path, Worktree: *q.Worktree}}
		if q.AfterRestart != target.WorkspaceRestart {
			writeErr(w, 409, "执行器状态已变化，请刷新列表再确认")
			return
		}
		if target.WorkspaceRestart {
			// Never advertise a saved folder on behalf of an old executor.
			// Returning it to this local UI is only for a disabled draft.
			if err := s.WorkspaceRegistry.Add(r.Context(), target.Info.Workspaces, project); err != nil {
				writeErr(w, 409, err.Error())
				return
			}
			pending, err := s.WorkspaceRegistry.Pending(target.Info.Workspaces)
			if err != nil {
				writeErr(w, 409, "操作未确认，请刷新列表后重试。")
				return
			}
			target.PendingWorkspaces = pending
		} else {
			info, err := s.Work.AddWorkspace(r.Context(), q.Node, project)
			if err != nil {
				writeErr(w, 409, err.Error())
				return
			}
			info.LocalWorkspaces = false
			target.Info = &info
			s.Notify("nodes")
		}
		writeJSON(w, target)
	default:
		writeErr(w, 400, "工作区请求无效")
	}
}

func pickFolder(ctx context.Context) (string, error) {
	ctx, cancel := context.WithTimeout(ctx, 2*time.Minute)
	defer cancel()
	// No browser data enters the script. Cancelling is not a failed grant.
	out, err := exec.CommandContext(ctx, "/usr/bin/osascript", "-e", `try
		return POSIX path of (choose folder with prompt "选择要添加到当前工作台的项目文件夹")
	on error number -128
		return ""
	end try`).Output()
	if err != nil {
		return "", errors.New("无法打开文件夹选择器，请手动填写路径")
	}
	return strings.TrimSuffix(string(out), "\n"), nil
}
