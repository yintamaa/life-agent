package api

import (
	"net/http"
	"net/url"
	"slices"
	"strings"

	"github.com/yintamaa/life-agent/pkg/firststart"
)

func (s *Server) usageQuota(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	if !s.workOK(w) {
		return
	}
	// A cross-site subresource or prefetch must not trigger native probes.
	site, dest := r.Header.Get("Sec-Fetch-Site"), r.Header.Get("Sec-Fetch-Dest")
	if !isPhone(r) && (site != "" && site != "same-origin" && site != "none" ||
		dest != "" && dest != "empty" || strings.Contains(r.Header.Get("Sec-Purpose"), "prefetch") || r.Header.Get("Purpose") == "prefetch") {
		writeErr(w, http.StatusForbidden, "请从工作台查看套餐额度")
		return
	}
	if r.Method == http.MethodHead {
		return
	}
	if r.URL.RawQuery == "" {
		writeJSON(w, s.Work.QuotaSnapshots(r.Context()))
		return
	}
	params, err := url.ParseQuery(r.URL.RawQuery)
	name, runtime := params.Get("node"), params.Get("runtime")
	if err != nil || len(params) != 2 || len(params["node"]) != 1 || len(params["runtime"]) != 1 ||
		name == "" || !slices.ContainsFunc(firststart.Tools(), func(t firststart.Tool) bool { return t.Runtime == runtime }) {
		writeErr(w, http.StatusBadRequest, "请选择执行电脑和已知工具")
		return
	}
	writeJSON(w, s.Work.Quota(r.Context(), name, runtime))
}
