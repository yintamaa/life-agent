package api

import (
	"database/sql"
	"errors"
	"net/http"
	"time"

	"github.com/yintamaa/life-agent/internal/extension"
	"github.com/yintamaa/life-agent/pkg/priority"
)

func (s *Server) priorities(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	ctx := r.Context()
	now := time.Now()
	if r.Method == http.MethodPost {
		var form struct {
			ID       string `json:"id"`
			State    string `json:"state"`
			Revision int64  `json:"revision"`
		}
		if !studioBody(w, r, &form) {
			return
		}
		if form.ID == "" || form.Revision < 1 || (form.State != "done" && form.State != "open" && form.State != "later" && form.State != "waiting" && form.State != "ignored") {
			writeErr(w, 400, "事项操作无效")
			return
		}
		err := s.Store.SetPriority(ctx, form.ID, form.State, form.Revision, now)
		if errors.Is(err, sql.ErrNoRows) {
			writeErr(w, 409, "事项已更新，请核对后再试")
			return
		}
		if err != nil {
			writeErr(w, 500, "事项保存失败")
			return
		}
		w.WriteHeader(http.StatusNoContent)
		return
	}
	view := r.URL.Query().Get("view")
	list := s.Store.Priorities
	if view == "today" || view == "reminder" {
		list = s.Store.Today
	}
	items, err := list(ctx, now)
	if err != nil {
		writeErr(w, 500, "事项加载失败")
		return
	}
	var summary priority.Summary
	var attentionAt int64
	if view == "reminder" || view == "today" {
		for _, item := range items {
			if item.State == "open" {
				summary.Add(item.Item, now)
				if item.Rank < 2 && !item.Personal {
					attentionAt = max(attentionAt, item.Updated, item.Wake)
					if near := item.Due - (2 * time.Hour).Milliseconds(); near <= now.UnixMilli() {
						attentionAt = max(attentionAt, near)
					}
				}
			}
		}
	}
	if view == "reminder" {
		tomorrow := time.Date(now.Year(), now.Month(), now.Day()+1, 0, 0, 0, 0, now.Location())
		writeJSON(w, map[string]any{"today": now.Format(time.DateOnly), "summary": summary, "next_day": tomorrow.UnixMilli(), "attention_at": min(attentionAt, now.UnixMilli())})
		return
	}
	prefs, err := s.triagePreferences(ctx)
	if err != nil {
		writeErr(w, 500, "分拣状态读取失败")
		return
	}
	capture, err := s.Store.Cursor(ctx, "inbox", "auto_todo")
	if err != nil {
		writeErr(w, 500, "待办设置读取失败")
		return
	}
	writeJSON(w, map[string]any{"items": items, "source": extension.LarkxSource, "ai": prefs.Enabled && s.inbox.classify != nil,
		"today": now.Format(time.DateOnly), "now": now.UnixMilli(), "summary": summary, "auto_todo": capture != "off", "editable": canManage(r)})
}

func (s *Server) priorityCapture(w http.ResponseWriter, r *http.Request) {
	var form struct {
		Enabled *bool `json:"enabled"`
	}
	if !studioBody(w, r, &form) {
		return
	}
	if form.Enabled == nil {
		writeErr(w, 400, "请选择是否自动加入待办")
		return
	}
	value := "off"
	if *form.Enabled {
		value = "on"
	}
	if err := s.Store.SetCursor(r.Context(), "inbox", "auto_todo", value); err != nil {
		writeErr(w, 500, "待办设置未保存，请重试")
		return
	}
	w.WriteHeader(http.StatusNoContent)
}
