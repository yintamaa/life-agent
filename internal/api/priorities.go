package api

import (
	"database/sql"
	"errors"
	"net/http"
	"time"

	"github.com/yintamaa/life-agent/internal/extension"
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
		if form.ID == "" || form.Revision < 1 || (form.State != "done" && form.State != "open" && form.State != "later" && form.State != "waiting") {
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
	items, err := s.Store.Priorities(ctx, now)
	if err != nil {
		writeErr(w, 500, "事项加载失败")
		return
	}
	prefs, err := s.triagePreferences(ctx)
	if err != nil {
		writeErr(w, 500, "分拣状态读取失败")
		return
	}
	writeJSON(w, map[string]any{"items": items, "source": extension.LarkxSource, "ai": prefs.Enabled && s.inbox.classify != nil})
}
