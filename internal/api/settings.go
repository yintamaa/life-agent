package api

import (
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"strings"

	"github.com/yintamaa/life-agent/pkg/configedit"
)

func (s *Server) settings(w http.ResponseWriter, r *http.Request) {
	if !phoneManager(r) && (UserFrom(r.Context()) != "local" || r.Header.Get("Sec-Fetch-Site") != "same-origin" || (r.Method == "POST" && r.Header.Get("Origin") == "")) {
		writeErr(w, 403, "请在运行服务的电脑上用本机地址打开设置")
		return
	}
	if s.EditSettings == nil {
		writeErr(w, 503, "服务未启用配置管理")
		return
	}
	var change *configedit.Change
	if r.Method == "POST" {
		change = &configedit.Change{}
		dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, 128<<10))
		dec.DisallowUnknownFields()
		if dec.Decode(change) != nil || dec.Decode(new(any)) != io.EOF || len(change.Values) == 0 || change.Version == "" {
			writeErr(w, 400, "请提交有效的配置改动")
			return
		}
	}
	snapshot, err := s.EditSettings(change)
	switch {
	case errors.Is(err, configedit.ErrConflict):
		writeErr(w, 409, err.Error())
	case errors.Is(err, configedit.ErrInvalid):
		writeErr(w, 400, err.Error())
	case err != nil:
		writeErr(w, 500, "无法安全读写配置，请检查文件格式与权限")
	default:
		if change != nil {
			for key := range change.Values {
				if strings.HasPrefix(key, "reasoning.") {
					s.Notify("reasoning")
					break
				}
			}
		}
		writeJSON(w, snapshot)
	}
}
