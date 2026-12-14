package api

import (
	"context"
	"log/slog"
	"net/http"
	"strconv"
	"strings"
	"time"

	kb "github.com/yintamaa/life-agent/internal/knowledge"
	"github.com/yintamaa/life-agent/internal/store"
)

func (s *Server) registerLibrary(mux *http.ServeMux) {
	mux.HandleFunc("GET /api/library", s.library)
	mux.HandleFunc("POST /api/library/{action}", localManagement(s.changeLibrary))
}

func (s *Server) changeLibrary(w http.ResponseWriter, r *http.Request) {
	var form struct {
		ID, Link, Kind, Project string
		Enabled                 bool
	}
	if !studioBody(w, r, &form) {
		return
	}
	ctx := r.Context()
	action := r.PathValue("action")
	var err error
	switch action {
	case "add":
		form.ID, err = s.Store.AddLink(ctx, store.LibrarySource{Link: form.Link, Kind: form.Kind, Project: form.Project})
	case "sync", "pause", "remove":
		err = s.Store.LinkAction(ctx, form.ID, action)
	case "auto":
		value := "no"
		if form.Enabled {
			if !s.workOK(w) {
				return
			}
			if _, ok, reason := s.Work.AssistantReady(ctx); !ok {
				writeErr(w, 400, reason)
				return
			}
			value = "yes"
		}
		err = s.Store.SetCursor(ctx, "library", "ai", value)
	case "retry":
		err = s.Store.RetryReport(ctx, form.ID)
	default:
		writeErr(w, 404, "无此操作")
		return
	}
	if err != nil {
		writeErr(w, 400, err.Error())
		return
	}
	s.Notify("knowledge")
	writeJSON(w, map[string]string{"id": form.ID})
}

func matchArticle(a store.Article, q string) bool {
	if q == "" || strings.Contains(strings.ToLower(a.Title+"\n"+a.Body+"\n"+a.Project), q) {
		return true
	}
	for _, c := range a.Sources {
		if strings.Contains(strings.ToLower(c.Link+"\n"+c.File+"\n"+c.Title), q) {
			return true
		}
	}
	return false
}

func (s *Server) library(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	sources, err := s.Store.Links(ctx)
	if err != nil {
		writeErr(w, 500, err.Error())
		return
	}
	groups, err := s.Store.Collections(ctx)
	if err != nil {
		writeErr(w, 500, err.Error())
		return
	}
	auto, err := s.Store.Cursor(ctx, "library", "ai")
	if err != nil {
		writeErr(w, 500, err.Error())
		return
	}
	reports, err := s.Store.LibraryReports(ctx)
	if err != nil {
		writeErr(w, 500, err.Error())
		return
	}
	v := r.URL.Query()
	q := strings.ToLower(strings.TrimSpace(v.Get("q")))
	offset, _ := strconv.Atoi(v.Get("offset"))
	items := []store.Article{}
	total := 0
	for i := range groups {
		g := &groups[i]
		if v.Get("topic") == "" || g.Topic == v.Get("topic") && g.Project == v.Get("project") {
			if auto == "yes" || len(reports) > 0 {
				for _, b := range g.Batches() {
					report, ok := reports[b.ID]
					if !ok && auto != "yes" {
						continue
					}
					if !ok {
						report = store.LibraryReport{ID: b.ID, State: "queued"}
					}
					g.Reports = append(g.Reports, report)
				}
			}
			for _, a := range g.Items {
				if v.Get("conflicts") == "1" && !a.Conflict || !matchArticle(a, q) {
					continue
				}
				if total >= offset && len(items) < 25 {
					items = append(items, a)
				}
				total++
			}
		}
		g.Items = nil
	}
	w.Header().Set("Cache-Control", "no-store")
	writeJSON(w, map[string]any{"sources": sources, "groups": groups, "items": items, "total": total, "auto": auto == "yes"})
}

func (s *Server) syncLink(ctx context.Context, d store.LibrarySource) error {
	child, cancel := context.WithTimeout(ctx, 90*time.Second)
	defer cancel()
	snap, err := kb.Fetch(child, d.Link, d.Kind)
	if child.Err() != nil {
		err = child.Err()
	}
	if ctx.Err() != nil {
		return ctx.Err()
	}
	if err = s.Store.PublishLink(ctx, d, snap, err); err != nil {
		return err
	}
	s.Notify("knowledge")
	return nil
}

// One fetch at a time. Let a batch of links settle before scheduling summaries.
func (s *Server) libraryLoop(ctx context.Context) {
	tick := time.NewTicker(4 * time.Second)
	defer tick.Stop()
	var checked time.Time
	for {
		select {
		case <-ctx.Done():
			return
		case now := <-tick.C:
			d, err := s.Store.NextLink(ctx, now)
			if err != nil {
				slog.Warn("library sources", "err", err)
				continue
			}
			if d.ID != "" {
				if err = s.syncLink(ctx, d); err != nil {
					slog.Warn("library sync", "err", err)
				}
				continue
			}
			if now.Sub(checked) >= 20*time.Second {
				checked = now
				if err = s.Work.OrganizeLibrary(ctx); err != nil {
					slog.Warn("library organize", "err", err)
				}
			}
		}
	}
}
