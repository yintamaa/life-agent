package api

import (
	"net/http"

	"github.com/yintamaa/life-agent/internal/store"
	"github.com/yintamaa/life-agent/internal/work"
)

func (s *Server) registerDelivery(mux *http.ServeMux) {
	mux.HandleFunc("GET /api/dev/deliveries", workbenchManagement(func(w http.ResponseWriter, r *http.Request) {
		if !s.workOK(w) {
			return
		}
		runs, err := s.Store.FilterWorkflowHistory(r.Context(), store.WorkflowFilter{Template: store.DeliveryTemplate, Include: r.URL.Query().Get("include")})
		if err != nil {
			writeErr(w, 500, err.Error())
			return
		}
		writeJSON(w, map[string]any{"profiles": s.Work.DeliveryProfiles(), "runs": runs})
	}))
	mux.HandleFunc("POST /api/dev/deliveries", workbenchManagement(func(w http.ResponseWriter, r *http.Request) {
		var q struct{ Agent, Input string }
		if !s.workOK(w) || !studioBody(w, r, &q) {
			return
		}
		run, err := s.Work.StartDelivery(r.Context(), q.Agent, q.Input)
		if err != nil {
			writeErr(w, 400, err.Error())
			return
		}
		writeJSON(w, run)
	}))
	mux.HandleFunc("POST /api/dev/deliveries/{id}", workbenchManagement(func(w http.ResponseWriter, r *http.Request) {
		var q work.DeliveryDecision
		if !s.workOK(w) || !studioBody(w, r, &q) {
			return
		}
		run, err := s.Work.DeliveryAction(r.Context(), r.PathValue("id"), q)
		if err != nil {
			writeErr(w, 409, err.Error())
			return
		}
		writeJSON(w, run)
	}))
}
