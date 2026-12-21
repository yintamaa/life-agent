package api

import (
	"encoding/json"
	"net/http"

	"github.com/yintamaa/life-agent/internal/work"
	"github.com/yintamaa/life-agent/pkg/dialog"
)

func (s *Server) searchSessions(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	if !s.workOK(w) {
		return
	}
	var search dialog.Search
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4096)).Decode(&search); err != nil {
		writeErr(w, http.StatusBadRequest, "查找条件无效")
		return
	}
	matcher, err := search.Compile()
	if err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	if name := r.PathValue("node"); name != "" {
		page, err := s.Work.SearchOutside(r.Context(), name, search)
		if err != nil {
			writeErr(w, http.StatusConflict, "无法检索这台电脑，请检查节点版本与连接，刷新会话后重试")
			return
		}
		writeJSON(w, page)
		return
	}
	page, err := s.Store.SearchTaskEvents(r.Context(), search, matcher, work.StripActions)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "读取对话失败，请重试")
		return
	}
	writeJSON(w, page)
}
