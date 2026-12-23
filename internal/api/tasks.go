package api

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/yintamaa/life-agent/internal/node"
	"github.com/yintamaa/life-agent/internal/store"
	"github.com/yintamaa/life-agent/internal/work"
	"github.com/yintamaa/life-agent/pkg/agent"
)

func (s *Server) registerWork(mux *http.ServeMux) {
	mux.HandleFunc("GET /api/nodes", s.nodes)
	mux.HandleFunc("POST /api/nodes/workspaces", workbenchManagement(s.changeWorkspace))
	mux.HandleFunc("POST /api/nodes/tools", workbenchManagement(s.changeTool))
	mux.HandleFunc("GET /api/usage/quota", s.usageQuota)
	mux.HandleFunc("GET /api/usage", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		if !s.workOK(w) {
			return
		}
		report, err := s.Store.AgentUsage(r.Context(), time.Now())
		if err != nil {
			writeErr(w, 500, "用量统计读取失败，请重试")
			return
		}
		writeJSON(w, report)
	})
	mux.HandleFunc("GET /api/agents", func(w http.ResponseWriter, r *http.Request) {
		if s.workOK(w) {
			writeJSON(w, s.Work.Agents(r.Context()))
		}
	})
	mux.HandleFunc("GET /api/tasks", s.listTasks)
	mux.HandleFunc("POST /api/tasks", s.createTask)
	mux.HandleFunc("POST /api/tasks/search", s.searchSessions)
	mux.HandleFunc("POST /api/outside/{node}/search", s.searchSessions)
	mux.HandleFunc("GET /api/tasks/{id}", s.getTask)
	mux.HandleFunc("GET /api/tasks/{id}/events", s.taskEvents)
	mux.HandleFunc("GET /api/tasks/{id}/events/{seq}/image", s.sessionImage)
	mux.HandleFunc("GET /api/outside/{node}/{id}/events/{seq}/image", s.sessionImage)
	mux.HandleFunc("POST /api/tasks/{id}/input", s.taskInput)
	mux.HandleFunc("POST /api/tasks/{id}/action", s.taskAction)
	mux.HandleFunc("POST /api/tasks/{id}/cancel", s.taskCancel)
	mux.HandleFunc("POST /api/tasks/{id}/close", s.taskClose)
	mux.HandleFunc("GET /api/tasks/{id}/children", s.taskChildren)
	mux.HandleFunc("POST /api/tasks/{id}/team/start", s.teamAction(func(r *http.Request) error {
		return s.Work.StartTeamPlan(r.Context(), r.PathValue("id"), r.URL.Query().Get("plan"))
	}))
	mux.HandleFunc("POST /api/tasks/{id}/team/summarize", s.teamAction(func(r *http.Request) error {
		return s.Work.SummarizeTeam(r.Context(), r.PathValue("id"))
	}))
	mux.HandleFunc("GET /api/outside", func(w http.ResponseWriter, r *http.Request) {
		if s.workOK(w) {
			list := s.Work.Outside()
			if !directLocalRequest(r) || UserFrom(r.Context()) != "local" || r.Header.Get("Sec-Fetch-Site") != "same-origin" {
				for i, o := range list {
					if o.Control != nil && o.Control.OwnerInput {
						c := *o.Control
						c.OwnerInput = false
						c.TurnID = ""
						list[i].Control = &c
					}
				}
			}
			if list == nil {
				list = []work.OutsideSession{}
			}
			writeJSON(w, list)
		}
	})
	mux.HandleFunc("GET /api/outside/{node}/{id}/events", s.outsideEvents)
	mux.HandleFunc("GET /api/outside/{node}/{id}/native", func(w http.ResponseWriter, r *http.Request) {
		if !s.workOK(w) {
			return
		}
		w.Header().Set("Cache-Control", "no-store")
		view, err := s.Work.NativeView(r.Context(), r.PathValue("node"), node.NativeQuery{ID: r.PathValue("id"), Lease: r.Header.Get("X-Outside-Lease"), Skills: r.URL.Query().Get("skills") == "1", Effort: r.URL.Query().Get("effort") == "1"})
		if err != nil {
			writeErr(w, 409, err.Error())
			return
		}
		writeJSON(w, view)
	})
	mux.HandleFunc("POST /api/outside/{node}/{id}/control", s.outsideControl)
	mux.HandleFunc("GET /api/approvals", s.listApprovals)
	mux.HandleFunc("POST /api/approvals/{id}", s.decideApproval)
	mux.HandleFunc("GET /api/node", func(w http.ResponseWriter, r *http.Request) {
		if s.workOK(w) {
			s.Work.ServeNode(w, r)
		}
	})
}

func (s *Server) workOK(w http.ResponseWriter) bool {
	if s.Work == nil {
		writeErr(w, http.StatusServiceUnavailable, "未启用 Agent 协同（config.yaml 里配置 node）")
		return false
	}
	return true
}

func notFoundOr400(w http.ResponseWriter, err error) {
	if errors.Is(err, sql.ErrNoRows) {
		writeErr(w, 404, "not found")
		return
	}
	writeErr(w, 400, err.Error())
}

func notFoundOr500(w http.ResponseWriter, err error) {
	if errors.Is(err, sql.ErrNoRows) {
		writeErr(w, 404, "not found")
		return
	}
	writeErr(w, 500, err.Error())
}

func canManageTools(r *http.Request) bool {
	return phoneManager(r) || (!isPhone(r) && UserFrom(r.Context()) == "local" && directLocalRequest(r))
}

func (s *Server) nodes(w http.ResponseWriter, r *http.Request) {
	if !s.workOK(w) {
		return
	}
	out := s.Work.Nodes(r.Context())
	for index := range out {
		out[index].Local = out[index].Local && canManageTools(r)
		out[index].WorkspaceAccess = s.workspaceAccess(r, &out[index])
		if info := out[index].Info; info != nil {
			info.LocalWorkspaces = false // private protocol capability, never a browser grant
		}
	}
	if out == nil {
		out = []work.NodeStatus{}
	}
	writeJSON(w, out)
}

func (s *Server) changeTool(w http.ResponseWriter, r *http.Request) {
	if !s.workOK(w) {
		return
	}
	if !canManageTools(r) || !phoneManager(r) && (r.Header.Get("Origin") == "" || r.Header.Get("Sec-Fetch-Site") != "same-origin") {
		writeErr(w, 403, "请在执行电脑上管理工具，或先为这台手机开启管理权限")
		return
	}
	var request struct{ Node, Workspace, Runtime, Action, Key string }
	decoder := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4096))
	decoder.DisallowUnknownFields()
	if decoder.Decode(&request) != nil || decoder.Decode(new(any)) != io.EOF {
		writeErr(w, 400, "运行工具请求无效")
		return
	}
	info, err := s.Work.ChangeTool(r.Context(), request.Node, request.Workspace, request.Runtime, request.Action, request.Key)
	if err != nil {
		writeErr(w, 409, err.Error())
		return
	}
	s.Notify("nodes")
	info.LocalWorkspaces = false
	writeJSON(w, info)
}

func (s *Server) listTasks(w http.ResponseWriter, r *http.Request) {
	if !s.workOK(w) {
		return
	}
	q := r.URL.Query()
	ts, err := s.Store.TasksByOrigin(r.Context(), q.Get("status"), atoi(q.Get("limit")), q.Get("origin"))
	if err != nil {
		writeErr(w, 500, err.Error())
		return
	}
	if q.Get("children") == "1" {
		sessions, err := s.Store.SessionTasks(r.Context(), ts)
		if err != nil {
			writeErr(w, http.StatusInternalServerError, "读取子代理失败，请刷新会话")
			return
		}
		writeJSON(w, sessions)
		return
	}
	writeJSON(w, ts)
}

func (s *Server) createTask(w http.ResponseWriter, r *http.Request) {
	if !s.workOK(w) {
		return
	}
	var req work.CreateReq
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 256<<10)).Decode(&req); err != nil {
		writeErr(w, 400, "bad json")
		return
	}
	// Idempotency: a retried "交给 Agent" must not start two agents.
	key := strings.TrimSpace(r.Header.Get("Idempotency-Key"))
	if key != "" {
		key = "task|" + key
		prev, err := s.Store.BeginOp(r.Context(), key)
		if err != nil {
			writeErr(w, 500, err.Error())
			return
		}
		if prev != nil {
			w.Header().Set("Idempotent-Replayed", "true")
			if prev.Status == 0 {
				writeErr(w, http.StatusConflict, "任务正在创建中")
				return
			}
			if prev.Status != http.StatusCreated {
				writeErr(w, prev.Status, prev.Body)
				return
			}
			t, err := s.Store.GetTask(r.Context(), prev.Body)
			if err != nil {
				notFoundOr500(w, err)
				return
			}
			w.WriteHeader(http.StatusCreated)
			writeJSON(w, t)
			return
		}
	}
	t, err := s.Work.Create(r.Context(), req)
	status, body := http.StatusCreated, t.ID
	if err != nil {
		status, body = http.StatusBadRequest, err.Error()
		if t.ID != "" { // stored but failed to start; surface the task anyway
			status, body = http.StatusBadGateway, err.Error()
		}
	}
	if key != "" {
		_ = s.Store.FinishOp(r.Context(), key, status, body)
	}
	if err != nil {
		writeErr(w, status, body)
		return
	}
	w.WriteHeader(http.StatusCreated)
	writeJSON(w, t)
}

func (s *Server) getTask(w http.ResponseWriter, r *http.Request) {
	if !s.workOK(w) {
		return
	}
	t, err := s.Store.GetTask(r.Context(), r.PathValue("id"))
	if err != nil {
		notFoundOr500(w, err)
		return
	}
	writeJSON(w, struct {
		store.Task
		Controls work.TaskControls `json:"controls"`
	}{t, s.Work.TaskControls(r.Context(), t)})
}

func (s *Server) taskAction(w http.ResponseWriter, r *http.Request) {
	if !s.workOK(w) {
		return
	}
	var action work.TaskAction
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 64<<10)).Decode(&action); err != nil {
		writeErr(w, 400, "消息格式错误或内容过长")
		return
	}
	if err := s.Work.TaskAction(r.Context(), r.PathValue("id"), action); err != nil {
		writeErr(w, http.StatusConflict, err.Error())
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (s *Server) taskEvents(w http.ResponseWriter, r *http.Request) {
	if !s.workOK(w) {
		return
	}
	after, _ := strconv.ParseInt(r.URL.Query().Get("after"), 10, 64)
	evs, err := s.Store.TaskEvents(r.Context(), r.PathValue("id"), after, atoi(r.URL.Query().Get("limit")))
	if err != nil {
		writeErr(w, 500, err.Error())
		return
	}
	if err := s.Store.LabelMemoryEvents(r.Context(), evs); err != nil {
		writeErr(w, 500, err.Error())
		return
	}
	for index, event := range evs {
		if event.Type != agent.EvResult {
			continue
		}
		var fields map[string]json.RawMessage
		if json.Unmarshal(event.Payload, &fields) != nil || fields["usage"] != nil || fields["input"] == nil {
			continue
		}
		if usage := agent.ReadUsage(event.Payload, "").Tokens; usage != nil {
			fields["usage"], _ = json.Marshal(usage)
			evs[index].Payload, _ = json.Marshal(fields)
		}
	}
	writeJSON(w, evs)
}

func (s *Server) taskInput(w http.ResponseWriter, r *http.Request) {
	if !s.workOK(w) {
		return
	}
	var body struct {
		Text   string  `json:"text"`
		Effort *string `json:"effort"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 64<<10)).Decode(&body); err != nil || strings.TrimSpace(body.Text) == "" {
		writeErr(w, 400, "text required")
		return
	}
	if err := s.Work.ContinueWithEffort(r.Context(), r.PathValue("id"), body.Text, body.Effort); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			notFoundOr500(w, err)
			return
		}
		writeErr(w, http.StatusConflict, err.Error())
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (s *Server) taskCancel(w http.ResponseWriter, r *http.Request) {
	if !s.workOK(w) {
		return
	}
	if err := s.Work.Cancel(r.Context(), r.PathValue("id")); err != nil {
		writeErr(w, http.StatusConflict, err.Error())
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (s *Server) taskClose(w http.ResponseWriter, r *http.Request) {
	if !s.workOK(w) {
		return
	}
	if err := s.Work.Close(r.Context(), r.PathValue("id")); err != nil {
		writeErr(w, http.StatusConflict, err.Error())
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (s *Server) taskChildren(w http.ResponseWriter, r *http.Request) {
	if !s.workOK(w) {
		return
	}
	ts, err := s.Store.ChildTasks(r.Context(), r.PathValue("id"))
	if err != nil {
		writeErr(w, 500, err.Error())
		return
	}
	writeJSON(w, ts)
}

// teamAction wraps a lead-level action (start a plan, retry a summary).
// Both are guarded by the lead's phase, so a double tap is a 409, not a
// second round.
func (s *Server) teamAction(fn func(*http.Request) error) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if !s.workOK(w) {
			return
		}
		if err := fn(r); err != nil {
			if errors.Is(err, sql.ErrNoRows) {
				notFoundOr500(w, err)
				return
			}
			writeErr(w, http.StatusConflict, err.Error())
			return
		}
		w.WriteHeader(http.StatusNoContent)
	}
}

func (s *Server) listApprovals(w http.ResponseWriter, r *http.Request) {
	if !s.workOK(w) {
		return
	}
	q := r.URL.Query()
	as, err := s.Store.ListApprovals(r.Context(), q.Get("task_id"), q.Get("pending") == "1")
	if err != nil {
		writeErr(w, 500, err.Error())
		return
	}
	writeJSON(w, as)
}

// decideApproval: first decision wins across devices. A late one gets 409
// with the approval as actually decided, so every device shows the truth.
func (s *Server) decideApproval(w http.ResponseWriter, r *http.Request) {
	if !s.workOK(w) {
		return
	}
	var body struct {
		Allow bool `json:"allow"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4<<10)).Decode(&body); err != nil {
		writeErr(w, 400, "bad json")
		return
	}
	who := UserFrom(r.Context())
	if who == "" {
		who = "local"
	}
	a, err := s.Work.Decide(r.Context(), r.PathValue("id"), body.Allow, who)
	switch {
	case errors.Is(err, store.ErrAlreadyDecided):
		w.Header().Set("Content-Type", "application/json; charset=utf-8")
		w.WriteHeader(http.StatusConflict)
		_ = json.NewEncoder(w).Encode(map[string]any{"error": "already", "approval": a})
	case errors.Is(err, sql.ErrNoRows):
		writeErr(w, 404, "not found")
	case err != nil:
		w.Header().Set("Content-Type", "application/json; charset=utf-8")
		w.WriteHeader(http.StatusGone)
		_ = json.NewEncoder(w).Encode(map[string]any{"error": err.Error(), "approval": a})
	default:
		writeJSON(w, a)
	}
}

// outsideEvents serves an outside session's transcript in the task event shape, read live from its node.
func (s *Server) outsideEvents(w http.ResponseWriter, r *http.Request) {
	if !s.workOK(w) {
		return
	}
	after, _ := strconv.ParseInt(r.URL.Query().Get("after"), 10, 64)
	evs, err := s.Work.OutsideEvents(r.Context(), r.PathValue("node"), r.PathValue("id"), after)
	if err != nil {
		if errors.Is(err, work.ErrOutsideGone) {
			writeErr(w, 404, err.Error())
			return
		}
		writeErr(w, 502, err.Error())
		return
	}
	type payload struct {
		Text    string `json:"text,omitempty"`
		Tool    string `json:"tool,omitempty"`
		Input   string `json:"input,omitempty"`
		IsError bool   `json:"is_error,omitempty"`
		CallID  string `json:"call_id,omitempty"`
	}
	out := make([]store.TaskEvent, 0, len(evs))
	for _, e := range evs {
		b, _ := json.Marshal(payload{Text: e.Text, Tool: e.Tool, Input: e.Input, IsError: e.IsError, CallID: e.CallID})
		out = append(out, store.TaskEvent{Seq: e.Seq, Type: e.Type, Payload: b, At: e.At})
	}
	writeJSON(w, out)
}

func (s *Server) outsideControl(w http.ResponseWriter, r *http.Request) {
	if !s.workOK(w) {
		return
	}
	var cmd node.ControlRequest
	key := strings.TrimSpace(r.Header.Get("Idempotency-Key"))
	if key == "" || len(key) > 120 || json.NewDecoder(http.MaxBytesReader(w, r.Body, 6<<20)).Decode(&cmd) != nil {
		writeErr(w, 400, "无效操作或缺少操作编号")
		return
	}
	switch cmd.Action {
	case "owner", "abort":
		if !directLocalRequest(r) || UserFrom(r.Context()) != "local" || r.Header.Get("Origin") == "" || r.Header.Get("X-Lifeagent-Admin") != "1" || r.Header.Get("Sec-Fetch-Site") != "same-origin" {
			writeErr(w, 403, "本人输入仅允许本机同源页面手动提交")
			return
		}
	case "thread_effort", "turn_effort", "attach", "detach", "send", "queue", "interrupt", "answer", "allow", "deny":
	default:
		writeErr(w, 400, "无效的会话操作")
		return
	}
	cmd.ID = r.PathValue("id")
	key = "outside|" + key
	prev, err := s.Store.BeginOp(r.Context(), key)
	if err != nil {
		writeErr(w, 500, err.Error())
		return
	}
	if prev != nil {
		if prev.Status == 204 {
			w.WriteHeader(204)
		} else {
			writeErr(w, 409, "该操作已提交，请在原会话核对结果")
		}
		return
	}
	err = s.Work.ControlOutside(r.Context(), r.PathValue("node"), cmd)
	status := 204
	if err != nil {
		status = 409
	}
	// Keep the receipt only. Neither prompts nor permission details go into client_ops.
	_ = s.Store.FinishOp(context.WithoutCancel(r.Context()), key, status, "")
	if err != nil {
		writeErr(w, status, err.Error())
		return
	}
	w.WriteHeader(status)
}
