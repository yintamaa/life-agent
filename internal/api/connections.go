package api

import (
	"encoding/json"
	"net"
	"net/http"
	"slices"
	"strings"

	"github.com/yintamaa/life-agent/internal/connector"
	"github.com/yintamaa/life-agent/internal/connector/feishu"
	"github.com/yintamaa/life-agent/internal/extension"
	"github.com/yintamaa/life-agent/internal/model"
)

type connection struct {
	Settings []extension.Setting `json:"settings,omitempty"`
	model.SourceStatus
	Enabled      bool     `json:"enabled"`
	CanSend      bool     `json:"can_send"`
	Blocked      string   `json:"blocked,omitempty"`
	Version      string   `json:"version,omitempty"`
	Account      string   `json:"account,omitempty"`
	Login        string   `json:"login,omitempty"`
	Capabilities []string `json:"capabilities,omitempty"`
}

// A management operation is allowed only on the hub's own loopback origin.
// Never turn an arbitrary browser-supplied directory, program or RPC into a process.
func localManagement(next http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		host, _, err := net.SplitHostPort(r.Host)
		if err != nil {
			host = strings.Trim(r.Host, "[]")
		}
		origin := r.Header.Get("Origin")
		if !isLoopback(r.RemoteAddr) || (host != "localhost" && !isLoopback(host)) ||
			r.Header.Get("Forwarded") != "" || r.Header.Get("X-Forwarded-For") != "" ||
			r.Header.Get("X-Lifeagent-Admin") != "1" ||
			(origin != "" && origin != "http://"+r.Host && origin != "https://"+r.Host) {
			writeErr(w, 403, "请在运行服务的电脑上用本机地址管理连接")
			return
		}
		next(w, r)
	}
}
func (s *Server) registerConnections(mux *http.ServeMux) {
	mux.HandleFunc("GET /api/connections", localManagement(s.connections))
	mux.HandleFunc("POST /api/connections/{id}/{action}", localManagement(s.changeConnection))
	mux.HandleFunc("GET /api/conversations/{id}/commands", localManagement(s.commands))
	mux.HandleFunc("POST /api/conversations/{id}/commands", localManagement(s.commands))
}

func (s *Server) connections(w http.ResponseWriter, r *http.Request) {
	rows := []connection{}
	for id, m := range s.Controls {
		row := connection{SourceStatus: m.Status.Snapshot(), Enabled: m.Running(), CanSend: s.canSend(id)}
		switch c := m.Source.(type) {
		case *feishu.Connector:
			if user := c.Account(); user != nil {
				row.Account = user.Name
			}
			row.Login = c.LoginState()
			if !row.CanSend && row.Enabled {
				row.Blocked = c.SendBlockedReason()
			}
		case *extension.Archive:
			if !row.Enabled {
				settings, err := c.Settings(r.Context(), s.Store)
				if err != nil {
					writeErr(w, 500, "无法读取扩展配置")
					return
				}
				row.Settings = settings
			}
			info := c.Info()
			row.Version = info.Version
			row.Capabilities = info.Supported
			row.Account = c.Account()
			if c.LoginAvailable() {
				if c.SignedIn() {
					row.Login = "signed_in"
				} else {
					row.Login = "available"
				}
			}
		}
		rows = append(rows, row)
	}
	slices.SortFunc(rows, func(a, b connection) int { return strings.Compare(b.ID, a.ID) })
	writeJSON(w, rows)
}
func (s *Server) changeConnection(w http.ResponseWriter, r *http.Request) {
	s.manageMu.Lock()
	defer s.manageMu.Unlock()
	m := s.Controls[r.PathValue("id")]
	if m == nil {
		writeErr(w, 404, "未登记该连接")
		return
	}
	action := r.PathValue("action")
	if ext, ok := m.Source.(*extension.Archive); ok && action == "settings" {
		if m.Running() {
			writeErr(w, 409, "请先暂停插件")
			return
		}
		var values map[string]string
		if json.NewDecoder(http.MaxBytesReader(w, r.Body, 8192)).Decode(&values) != nil {
			writeErr(w, 400, "配置格式无效")
			return
		}
		if err := ext.SaveSettings(r.Context(), s.Store, values); err != nil {
			writeErr(w, 400, "请检查允许的配置项和选项")
			return
		}
		w.WriteHeader(204)
		return
	}
	if ext, ok := m.Source.(*extension.Archive); ok && (action == "login" || action == "poll" || action == "logout") {
		prompt, err := ext.Login(r.Context(), action)
		if err != nil {
			writeErr(w, 400, err.Error())
			return
		}
		writeJSON(w, prompt)
		return
	}
	if cli, ok := m.Source.(*feishu.Connector); ok {
		switch action {
		case "login":
			if m.Running() {
				writeErr(w, 409, "请先暂停同步，再为原账号扫码授权")
				return
			}
			prompt, err := cli.BeginLogin(r.Context())
			if err != nil {
				writeErr(w, 400, err.Error())
				return
			}
			writeJSON(w, prompt)
			return
		case "cancel":
			cli.CancelLogin()
			w.WriteHeader(204)
			return
		case "start":
			if cli.LoginState() == "pending" {
				writeErr(w, 409, "扫码授权尚未结束")
				return
			}
			cli.CancelLogin()
		}
	}
	if err := m.Change(r.Context(), action); err != nil {
		writeErr(w, 400, err.Error())
		return
	}
	w.WriteHeader(204)
}

func (s *Server) commands(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	conv, err := s.Store.GetConversation(ctx, r.PathValue("id"))
	if err != nil {
		notFoundOr500(w, err)
		return
	}
	source, ok := s.Connectors[conv.Source].(interface {
		CommandDefaults() connector.CommandConfig
	})
	if !ok || conv.NativeID == "" || s.Work == nil {
		writeErr(w, 404, "此会话不支持本人指令")
		return
	}
	agents := []string{}
	for _, p := range s.Work.Presets {
		agents = append(agents, p.Name)
	}
	if r.Method == "POST" {
		var body struct {
			Agent *string `json:"agent"`
		}
		if json.NewDecoder(http.MaxBytesReader(w, r.Body, 2048)).Decode(&body) != nil || body.Agent == nil || (*body.Agent != "" && !slices.Contains(agents, *body.Agent)) {
			writeErr(w, 400, "请选择可用的 Agent")
			return
		}
		if err := connector.SetCommands(ctx, s.Store, conv.Source, conv.NativeID, *body.Agent); err != nil {
			writeErr(w, 500, "无法保存本人指令")
			return
		}
	}
	cfg, _, err := source.CommandDefaults().CommandsFor(ctx, s.Store, conv.Source, conv.NativeID)
	if err != nil {
		writeErr(w, 500, "无法读取本人指令")
		return
	}
	writeJSON(w, map[string]any{"agent": cfg.Agent, "agents": agents, "prefix": cfg.Prefix})
}
