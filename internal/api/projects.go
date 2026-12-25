package api

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"slices"
	"time"

	"github.com/yintamaa/life-agent/internal/node"
	"github.com/yintamaa/life-agent/internal/work"
)

// A logged-in workbench may choose within the executor's project roots.
// This does not confer local picker, arbitrary path, or device management
// privileges. A phone retains its own independently revocable grant.
func canChooseProject(r *http.Request) bool {
	if isPhone(r) {
		return phoneManager(r)
	}
	user := UserFrom(r.Context())
	return user != "" && (user != "local" || directLocalRequest(r))
}

func projectPost(next http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		origin := r.Header.Get("Origin")
		same := (origin == "https://"+r.Host || origin == "http://"+r.Host) && r.Header.Get("Sec-Fetch-Site") == "same-origin"
		if !canChooseProject(r) || r.Header.Get("X-Lifeagent-Admin") != "1" || !phoneManager(r) && !same {
			writeErr(w, 403, "请从已登录的工作台操作。手机需已获得管理权限。")
			return
		}
		next(w, r)
	}
}

func (s *Server) browserNode(r *http.Request, status work.NodeStatus) work.NodeStatus {
	status.Local = status.Local && canManageTools(r)
	status.WorkspaceAccess = s.workspaceAccess(r, &status)
	if !canChooseProject(r) && status.Online {
		status.ProjectAccess = "restricted"
	}
	status.ProjectTools = status.ProjectAccess == "ready" && canManageTools(r)
	if info := status.Info; info != nil {
		// Wire capabilities are not UI permissions. Never mutate shared slices.
		info.LocalWorkspaces, info.ProjectFolders, info.ProjectDisabled = false, false, false
		if !status.Local && status.ProjectAccess != "ready" {
			info.Tools = withoutToolKeys(info.Tools)
		}
	}
	return status
}

func withoutToolKeys(tools []node.ToolInfo) []node.ToolInfo {
	result := slices.Clone(tools)
	for i := range result {
		result[i].Keys = nil
	}
	return result
}

func (s *Server) projects(w http.ResponseWriter, r *http.Request) {
	if !s.workOK(w) {
		return
	}
	var q struct {
		Node   string `json:"node"`
		Action string `json:"action"`
		node.ProjectRequest
	}
	decoder := json.NewDecoder(http.MaxBytesReader(w, r.Body, 16384))
	decoder.DisallowUnknownFields()
	if decoder.Decode(&q) != nil || decoder.Decode(new(any)) != io.EOF || q.Node == "" ||
		(q.Action != "browse" && q.Action != "bind" && q.Action != "create") {
		writeErr(w, 400, "工作区请求无效")
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 50*time.Second)
	defer cancel()
	if q.Action == "browse" {
		page, err := s.Work.BrowseProjects(ctx, q.Node, q.ProjectRequest)
		if err != nil {
			writeErr(w, 409, err.Error())
			return
		}
		writeJSON(w, page)
		return
	}
	info, err := s.Work.RegisterProject(ctx, q.Node, q.ProjectRequest, q.Action == "create")
	if err != nil {
		writeErr(w, 409, err.Error())
		return
	}
	s.Notify("nodes")
	for _, status := range s.Work.Nodes(ctx) {
		if status.Name == q.Node && status.ProjectAccess == "ready" && status.Online && status.Info != nil &&
			info.Name == status.Info.Name && slices.ContainsFunc(info.Workspaces, func(p node.WorkspaceInfo) bool {
			return p.Name == q.Name && p.Worktree == q.Worktree && (q.Action == "create" || p.Path == q.Path) &&
				slices.Contains(status.Info.Workspaces, p)
		}) {
			writeJSON(w, s.browserNode(r, status))
			return
		}
	}
	writeErr(w, 409, "操作未确认，请刷新列表后重试。")
}
