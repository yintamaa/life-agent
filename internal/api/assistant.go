package api

import (
	"encoding/json"
	"net/http"

	"github.com/yintamaa/life-agent/internal/store"
)

// 小刺 (main session) endpoints:
//
//	GET  /api/assistant               main session, notes, readiness
//	POST /api/assistant/messages      {text}: talk to 小刺 (queued while it is busy)
//	POST /api/assistant/handoff       start the next generation
//	POST /api/assistant/notes/{id}    {action: accept|cancel|resume, text?}: the user acts on a note
//
// The main session's conversation is an ordinary task timeline:
// GET /api/tasks/{main.id}/events.
func (s *Server) registerAssistant(mux *http.ServeMux) {
	mux.HandleFunc("GET /api/assistant", s.assistantState)
	mux.HandleFunc("POST /api/assistant/messages", s.assistantAsk)
	mux.HandleFunc("POST /api/assistant/handoff", s.assistantHandoff)
	mux.HandleFunc("POST /api/assistant/notes/{id}", s.assistantNote)
}

// noteView adds what the note board needs from the note's task.
type noteView struct {
	store.Note
	TaskStatus       string `json:"task_status"`
	PendingApprovals int    `json:"pending_approvals"`
	Node             string `json:"node"`
	AgentTitle       string `json:"agent_title"`
}

type assistantState struct {
	Main           *store.Task `json:"main"`
	Busy           bool        `json:"busy"`
	Queued         int         `json:"queued"`
	SuggestHandoff bool        `json:"suggest_handoff"`
	Agent          string      `json:"agent"`
	AgentReady     bool        `json:"agent_ready"`
	AgentReason    string      `json:"agent_reason,omitempty"`
	Notes          []noteView  `json:"notes"`
}

func (s *Server) assistantState(w http.ResponseWriter, r *http.Request) {
	if !s.workOK(w) {
		return
	}
	ctx := r.Context()
	out := assistantState{Notes: []noteView{}}
	agents := s.Work.Agents(ctx)
	titles := map[string]string{}
	for _, a := range agents {
		titles[a.Name] = a.Title
	}
	if name, err := s.Work.AssistantAgent(ctx); err != nil {
		out.AgentReason = err.Error()
	} else {
		out.Agent, out.AgentReason = name, "没有名为 "+name+" 的 Agent"
		for _, a := range agents {
			if a.Name == name {
				out.AgentReady, out.AgentReason = a.Available, a.Reason
			}
		}
	}
	if main, ok := s.Work.Main(ctx); ok {
		out.Main = &main
		out.Busy = main.Status == store.TaskRunning || main.Status == store.TaskQueued || main.Status == store.TaskWaiting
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
			v.TaskStatus, v.PendingApprovals, v.Node = t.Status, t.PendingApprovals, t.Node
		}
		out.Notes = append(out.Notes, v)
	}
	writeJSON(w, out)
}

func (s *Server) assistantAsk(w http.ResponseWriter, r *http.Request) {
	if !s.workOK(w) {
		return
	}
	var body struct {
		Text string `json:"text"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 64<<10)).Decode(&body); err != nil {
		writeErr(w, 400, "bad json")
		return
	}
	t, err := s.Work.Ask(r.Context(), body.Text)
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
