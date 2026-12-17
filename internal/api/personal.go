package api

import (
	"database/sql"
	"errors"
	"net/http"

	"github.com/yintamaa/life-agent/internal/store"
	"github.com/yintamaa/life-agent/pkg/todo"
)

func (s *Server) personalTodos(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	if r.Method == http.MethodPost {
		var form todo.Change
		if !studioBody(w, r, &form) {
			return
		}
		c, err := form.Normalize()
		if err != nil {
			writeErr(w, 400, err.Error())
			return
		}
		err = s.Store.SavePersonal(r.Context(), c)
		if errors.Is(err, store.ErrAlreadyCollected) {
			writeJSON(w, map[string]string{"notice": err.Error()})
			return
		}
		if errors.Is(err, sql.ErrNoRows) {
			writeErr(w, 409, "待办已更新，请刷新后再试")
			return
		}
		if err != nil {
			writeErr(w, 500, "待办保存失败")
			return
		}
		w.WriteHeader(204)
		return
	}
	items, err := s.Store.PersonalTodos(r.Context())
	if err != nil {
		writeErr(w, 500, "待办加载失败")
		return
	}
	writeJSON(w, items)
}
