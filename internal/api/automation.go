package api

import (
	"encoding/json"
	"io"
	"net/http"
	"strings"

	"github.com/yintamaa/life-agent/internal/store"
)

func (s *Server) registerAutomation(mux *http.ServeMux) {
	handle := func(pattern string, f func(http.ResponseWriter, *http.Request)) {
		mux.HandleFunc(pattern, func(w http.ResponseWriter, r *http.Request) {
			if s.workOK(w) {
				f(w, r)
			}
		})
	}
	handle("GET /api/templates", func(w http.ResponseWriter, r *http.Request) {
		templates, err := s.Store.Templates(r.Context())
		if err != nil {
			notFoundOr500(w, err)
			return
		}
		writeJSON(w, templates)
	})
	save := func(w http.ResponseWriter, r *http.Request) {
		var spec store.TemplateSpec
		if !decodeAutomation(w, r, &spec) {
			return
		}
		t, err := s.Work.SaveTemplate(r.Context(), r.PathValue("id"), spec)
		if err != nil {
			notFoundOr400(w, err)
			return
		}
		writeJSON(w, t)
	}
	handle("POST /api/templates", save)
	handle("PUT /api/templates/{id}", save)
	handle("DELETE /api/templates/{id}", func(w http.ResponseWriter, r *http.Request) {
		if err := s.Work.DeleteTemplate(r.Context(), r.PathValue("id")); err != nil {
			notFoundOr500(w, err)
			return
		}
		w.WriteHeader(http.StatusNoContent)
	})
	handle("POST /api/templates/{id}/schedule", func(w http.ResponseWriter, r *http.Request) {
		var body struct {
			Paused *bool `json:"paused"`
		}
		if !decodeAutomation(w, r, &body) {
			return
		}
		if body.Paused == nil {
			writeErr(w, 400, "paused required")
			return
		}
		t, err := s.Work.SetSchedulePaused(r.Context(), r.PathValue("id"), *body.Paused)
		if err != nil {
			notFoundOr400(w, err)
			return
		}
		writeJSON(w, t)
	})
	handle("GET /api/workflow-runs", func(w http.ResponseWriter, r *http.Request) {
		runs, err := s.Store.WorkflowRuns(r.Context(), false)
		if err != nil {
			notFoundOr500(w, err)
			return
		}
		writeJSON(w, runs)
	})
	handle("GET /api/workflow-runs/{id}", func(w http.ResponseWriter, r *http.Request) {
		run, err := s.Store.WorkflowRun(r.Context(), r.PathValue("id"))
		if err != nil {
			notFoundOr500(w, err)
			return
		}
		writeJSON(w, run)
	})
	handle("POST /api/templates/{id}/runs", func(w http.ResponseWriter, r *http.Request) {
		var body struct {
			Instruction    string `json:"instruction"`
			ConversationID string `json:"conversation_id"`
		}
		if !decodeAutomation(w, r, &body) {
			return
		}
		run, err := s.Work.StartWorkflow(r.Context(), r.PathValue("id"), body.Instruction, body.ConversationID, strings.TrimSpace(r.Header.Get("Idempotency-Key")))
		if err != nil {
			notFoundOr400(w, err)
			return
		}
		writeJSON(w, run)
	})
	handle("POST /api/workflow-runs/{id}/{action}", func(w http.ResponseWriter, r *http.Request) {
		var body struct {
			Revision int `json:"revision"`
		}
		if !decodeAutomation(w, r, &body) {
			return
		}
		run, err := s.Work.WorkflowAction(r.Context(), r.PathValue("id"), r.PathValue("action"), body.Revision)
		if err != nil {
			notFoundOr400(w, err)
			return
		}
		writeJSON(w, run)
	})
}

func decodeAutomation(w http.ResponseWriter, r *http.Request, dst any) bool {
	dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, 128<<10))
	dec.DisallowUnknownFields()
	if dec.Decode(dst) != nil || dec.Decode(new(any)) != io.EOF {
		writeErr(w, 400, "请求格式无效")
		return false
	}
	return true
}
