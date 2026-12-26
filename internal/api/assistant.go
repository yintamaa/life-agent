package api

import (
	"encoding/json"
	"errors"
	"net/http"
	"time"

	"github.com/yintamaa/life-agent/internal/store"
	"github.com/yintamaa/life-agent/internal/work"
	"github.com/yintamaa/life-agent/pkg/goal"
)

// 小刺 (main session) endpoints:
//
//	GET  /api/assistant               main session, notes, readiness
//	GET  /api/assistant/models?runtime=...   model catalog and defaults
//	POST /api/assistant/messages      {text, choice?, runtime?, switch_from?}: talk to 小刺 (queued while it is busy)
//	POST /api/assistant/handoff       start the next generation
//	POST /api/assistant/notes/{id}    {action: accept|cancel|resume, text?}: the user acts on a note
//
// The main session's conversation is an ordinary task timeline:
// GET /api/tasks/{main.id}/events.
func (s *Server) registerAssistant(mux *http.ServeMux) {
	mux.HandleFunc("GET /api/assistant", s.assistantState)
	mux.HandleFunc("GET /api/assistant/topics", func(w http.ResponseWriter, r *http.Request) {
		if !s.workOK(w) {
			return
		}
		topics, err := s.Store.AssistantTopics(r.Context())
		if err != nil {
			writeErr(w, 500, err.Error())
			return
		}
		writeJSON(w, topics)
	})
	mux.HandleFunc("GET /api/session/models", func(w http.ResponseWriter, r *http.Request) {
		if !s.workOK(w) {
			return
		}
		w.Header().Set("Cache-Control", "no-store")
		q := r.URL.Query()
		out, err := s.Work.SessionModels(r.Context(), q.Get("node"), q.Get("workspace"), q.Get("runtime"))
		if err != nil {
			writeErr(w, 503, err.Error())
			return
		}
		writeJSON(w, out)
	})
	mux.HandleFunc("GET /api/assistant/models", func(w http.ResponseWriter, r *http.Request) {
		if !s.workOK(w) {
			return
		}
		w.Header().Set("Cache-Control", "no-store")
		out, err := s.Work.AssistantModels(r.Context(), r.URL.Query().Get("runtime"))
		if err != nil {
			writeErr(w, 503, err.Error())
			return
		}
		writeJSON(w, out)
	})
	mux.HandleFunc("POST /api/assistant/messages", s.assistantAsk)
	mux.HandleFunc("POST /api/assistant/goals/{id}/integrate", func(w http.ResponseWriter, r *http.Request) {
		if !s.workOK(w) {
			return
		}
		if !directLocalRequest(r) || UserFrom(r.Context()) != "local" || r.Header.Get("X-Lifeagent-Admin") != "1" || r.Header.Get("Origin") != "" {
			writeErr(w, 403, "仅允许本机验收程序提交")
			return
		}
		var body struct {
			Winner  string       `json:"winner"`
			Receipt goal.Receipt `json:"receipt"`
		}
		dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, 16<<10))
		dec.DisallowUnknownFields()
		if dec.Decode(&body) != nil {
			writeErr(w, 400, "验收记录格式错误")
			return
		}
		if err := s.Work.IntegrateGoal(r.Context(), r.PathValue("id"), body.Winner, body.Receipt); err != nil {
			writeErr(w, 409, err.Error())
			return
		}
		w.WriteHeader(http.StatusNoContent)
	})
	mux.HandleFunc("POST /api/assistant/goals/{id}/{command}", func(w http.ResponseWriter, r *http.Request) {
		if !s.workOK(w) {
			return
		}
		if err := s.Work.ControlGoal(r.Context(), r.PathValue("id"), r.PathValue("command")); err != nil {
			writeErr(w, 409, err.Error())
			return
		}
		w.WriteHeader(http.StatusNoContent)
	})
	mux.HandleFunc("POST /api/assistant/handoff", s.assistantHandoff)
	mux.HandleFunc("POST /api/assistant/notes/{id}", s.assistantNote)
}

// noteView adds what the note board needs from the note's task.
type noteView struct {
	RoleID   string `json:"role_id,omitempty"`
	ReviewOf string `json:"review_of,omitempty"`
	store.Note
	TaskStatus       string     `json:"task_status"`
	PendingApprovals int        `json:"pending_approvals"`
	Node             string     `json:"node"`
	AgentTitle       string     `json:"agent_title"`
	Activity         string     `json:"activity,omitempty"`
	ActivityAt       *time.Time `json:"activity_at,omitempty"`
	TurnAt           *time.Time `json:"turn_at,omitempty"`
}

type assistantState struct {
	Preview              string               `json:"preview,omitempty"`
	IntegrationSupported bool                 `json:"integration_supported"`
	ReviewIssue          string               `json:"review_issue,omitempty"`
	Roles                []work.AssistantRole `json:"roles,omitempty"`
	Ticket               string               `json:"ticket,omitempty"`
	Approvals            []store.Approval     `json:"approvals,omitempty"`
	Runtime              string               `json:"runtime"`
	Runtimes             []string             `json:"runtimes"`
	ToolTarget           *work.ToolTarget     `json:"tool_target,omitempty"`
	Choice               store.ModelChoice    `json:"choice"`
	Main                 *store.Task          `json:"main"`
	Busy                 bool                 `json:"busy"`
	Queued               int                  `json:"queued"`
	CanStartTopic        bool                 `json:"can_start_topic"`
	SuggestHandoff       bool                 `json:"suggest_handoff"`
	Agent                string               `json:"agent"`
	AgentReady           bool                 `json:"agent_ready"`
	AgentReason          string               `json:"agent_reason,omitempty"`
	Notes                []noteView           `json:"notes"`
	PersonalPreferences  int                  `json:"personal_preferences,omitempty"`
}

func (s *Server) assistantState(w http.ResponseWriter, r *http.Request) {
	if !s.workOK(w) {
		return
	}
	ctx := r.Context()
	out := assistantState{IntegrationSupported: true, Notes: []noteView{}}
	out.PersonalPreferences, _ = s.Store.PersonalPreferenceCount(ctx)
	agents := s.Work.Agents(ctx)
	out.Roles = s.Work.AssistantRoles(ctx, agents)
	out.ReviewIssue = s.Work.ReviewIssue(out.Roles)
	titles := map[string]string{}
	for _, a := range agents {
		titles[a.Name] = a.Title
	}
	out.Agent, out.AgentReady, out.AgentReason = s.Work.AssistantReady(ctx)
	out.Runtime, out.Runtimes, out.ToolTarget = s.Work.AssistantTools(ctx)
	if out.ToolTarget != nil {
		out.ToolTarget.Local = out.ToolTarget.Local && canManageTools(r)
		out.ToolTarget.ChooseTool = out.ToolTarget.ProjectTools && canChooseProject(r)
		out.ToolTarget.ProjectTools = out.ToolTarget.ProjectTools && canManageTools(r)
		if !out.ToolTarget.ChooseTool && !out.ToolTarget.Local {
			out.ToolTarget.Tools = withoutToolKeys(out.ToolTarget.Tools)
		}
	}
	if main, ok := s.Work.Main(ctx); ok {
		out.Main = &main
		if main.Status == store.TaskRunning {
			out.Preview = s.Work.AssistantPreview(main.ID)
		}
		out.CanStartTopic = work.CanStartTopic(main)
		out.Ticket = s.Work.InputTicket(main)
		if main.PendingApprovals > 0 {
			out.Approvals, _ = s.Store.ListApprovals(ctx, main.ID, true)
		}
		out.Choice = work.NextChoice(main.Team)
		out.Busy = main.Status == store.TaskRunning || main.Status == store.TaskQueued || main.Status == store.TaskWaiting || main.Team.Awaiting
		out.Queued = len(main.Team.Inbox)
		out.SuggestHandoff = s.Work.SuggestHandoff(main) && !main.Team.Retired
	}
	notes, err := s.Store.ListNotes(ctx, 20)
	if err != nil {
		writeErr(w, 500, err.Error())
		return
	}
	for _, n := range notes {
		v := noteView{Note: n, AgentTitle: titles[n.Agent]}
		if t, err := s.Store.GetTask(ctx, n.TaskID); err == nil {
			if t.Team != nil && t.Team.RoleID != "" {
				v.RoleID, v.AgentTitle, v.ReviewOf = t.Team.RoleID, t.Team.RoleName, t.Team.ReviewOf
			}
			v.TaskStatus, v.PendingApprovals, v.Node = t.Status, t.PendingApprovals, t.Node
			v.Activity, v.ActivityAt, v.TurnAt = t.Activity, t.ActivityAt, t.TurnAt
		}
		out.Notes = append(out.Notes, v)
	}
	writeJSON(w, out)
}

func (s *Server) assistantAsk(w http.ResponseWriter, r *http.Request) {
	if !s.workOK(w) {
		return
	}
	var body work.AssistantInput
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 64<<10)).Decode(&body); err != nil {
		writeErr(w, 400, "bad json")
		return
	}
	t, err := s.Work.AssistantMessage(r.Context(), body)
	if errors.Is(err, store.ErrPriorityChanged) || errors.Is(err, store.ErrPrioritySent) {
		writeErr(w, http.StatusConflict, err.Error())
		return
	}
	if err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, t)
}

func (s *Server) assistantHandoff(w http.ResponseWriter, r *http.Request) {
	if !s.workOK(w) {
		return
	}
	t, err := s.Work.Handoff(r.Context())
	if err != nil {
		writeErr(w, http.StatusConflict, err.Error())
		return
	}
	writeJSON(w, t)
}

func (s *Server) assistantNote(w http.ResponseWriter, r *http.Request) {
	if !s.workOK(w) {
		return
	}
	var body struct {
		Action string `json:"action"`
		Text   string `json:"text"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 16<<10)).Decode(&body); err != nil {
		writeErr(w, 400, "bad json")
		return
	}
	if err := s.Work.NoteAction(r.Context(), r.PathValue("id"), body.Action, body.Text); err != nil {
		notFoundOr400(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}
