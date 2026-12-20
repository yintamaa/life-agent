package api

import (
	"encoding/json"
	"net"
	"net/http"
	"slices"
	"strings"

	"github.com/yintamaa/life-agent/internal/extension"
	"github.com/yintamaa/life-agent/internal/work"
	connector "github.com/yintamaa/life-agent/pkg/channel"
)

type connection struct {
	Settings []extension.Setting `json:"settings,omitempty"`
	connector.SourceStatus
	Enabled      bool     `json:"enabled"`
	CanSend      bool     `json:"can_send"`
	Version      string   `json:"version,omitempty"`
	Account      string   `json:"account,omitempty"`
	Login        string   `json:"login,omitempty"`
	Capabilities []string `json:"capabilities,omitempty"`
}

// A management operation is allowed only on the hub's own loopback origin.
// Never turn an arbitrary browser-supplied directory, program or RPC into a process.
func directLocalRequest(r *http.Request) bool {
	host, _, err := net.SplitHostPort(r.Host)
	if err != nil {
		host = strings.Trim(r.Host, "[]")
	}
	origin := r.Header.Get("Origin")
	return isLoopback(r.RemoteAddr) && (host == "localhost" || isLoopback(host)) &&
		r.Header.Get("Forwarded") == "" && r.Header.Get("X-Forwarded-For") == "" &&
		(origin == "" || origin == "http://"+r.Host || origin == "https://"+r.Host)
}

func workbenchManagement(next http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		if !canManage(r) || r.Header.Get("X-Lifeagent-Admin") != "1" {
			if UserFrom(r.Context()) == "android" {
				writeErr(w, 403, "请点电脑工作台右上角的「设备配对」，为这台手机点「允许管理」。")
			} else {
				writeErr(w, 403, "请在运行服务的电脑上用本机地址管理连接")
			}
			return
		}
		next(w, r)
	}
}
func (s *Server) registerConnections(mux *http.ServeMux) {
	mux.HandleFunc("GET /api/connections", workbenchManagement(s.connections))
	mux.HandleFunc("POST /api/connections/{id}/{action}", workbenchManagement(s.changeConnection))
	mux.HandleFunc("POST /api/conversations/{id}/attachment", workbenchManagement(s.sendAttachment))
	mux.HandleFunc("POST /api/conversations/{id}/reaction", workbenchManagement(s.reaction))
	mux.HandleFunc("POST /api/conversations/{id}/read-receipt", workbenchManagement(s.readReceipt))
	mux.HandleFunc("POST /api/conversations/{id}/history", workbenchManagement(s.history))
	mux.HandleFunc("POST /api/conversations/{id}/prepare-send", workbenchManagement(s.prepareSend))
	mux.HandleFunc("GET /api/conversations/{id}/commands", workbenchManagement(s.commands))
	mux.HandleFunc("POST /api/conversations/{id}/commands", workbenchManagement(s.commands))
}

func (s *Server) prepareSend(w http.ResponseWriter, r *http.Request) {
	conv, err := s.Store.GetConversation(r.Context(), r.PathValue("id"))
	if err != nil {
		notFoundOr500(w, err)
		return
	}
	ext, ok := s.Connectors[conv.Source].(*extension.Archive)
	if !ok || !s.manualSend(conv.Source, r) {
		writeErr(w, 403, "请确认已在本机登录飞书且此渠道允许手动发送")
		return
	}
	fingerprint, err := ext.PrepareManual(r.Context(), conv.NativeID)
	if err != nil {
		writeErr(w, 422, err.Error())
		return
	}
	writeJSON(w, map[string]any{"fingerprint": fingerprint, "can_reply": ext.CanReplyManual(conv.NativeID), "can_react": ext.CanReact(r.Context(), conv.NativeID), "can_attach": ext.CanAttach(), "emoji_keys": ext.EmojiKeys(r.Context())})
}

func (s *Server) manualSend(id string, r *http.Request) bool {
	ext, ok := s.Connectors[id].(*extension.Archive)
	control := s.Controls[id]
	return ok && ext.ManualSend() && (control == nil || control.Running()) && canManage(r)
}

func (s *Server) connections(w http.ResponseWriter, r *http.Request) {
	rows := []connection{}
	for id, m := range s.Controls {
		row := connection{SourceStatus: m.Status.Snapshot(), Enabled: m.Running(), CanSend: s.canSend(id) || s.manualSend(id, r)}
		if c, ok := m.Source.(*extension.Archive); ok {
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
				} else if c.NeedsLogin() {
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
	if ext, ok := m.Source.(*extension.Archive); ok && (action == "login" || action == "poll" || action == "cancel" || action == "logout") {
		var body struct {
			Flow string `json:"flow"`
		}
		if (action == "poll" || action == "cancel") && json.NewDecoder(http.MaxBytesReader(w, r.Body, 1024)).Decode(&body) != nil {
			writeErr(w, 400, "无效的扫码请求")
			return
		}
		prompt, err := ext.Login(r.Context(), action, body.Flow)
		if err != nil {
			writeErr(w, 400, err.Error())
			return
		}
		writeJSON(w, prompt)
		return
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
	defaultAgent := ""
	runtimes := map[string]string{}
	for _, p := range s.Work.Presets {
		agents = append(agents, p.Name)
		runtimes[p.Name] = p.Runtime
		// Bind a conversation to a stable preset, independent of which
		// machines happen to be online when the settings are opened.
		if defaultAgent == "" && p.Runtime == work.DefaultRuntime {
			defaultAgent = p.Name
		}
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
	writeJSON(w, map[string]any{
		"agent": cfg.Agent, "agents": agents, "prefix": cfg.Prefix,
		"default_agent": defaultAgent, "runtime": runtimes[cfg.Agent],
	})
}

// LocalPanel protects both the standalone node UI and the Hub pairing page.
func LocalPanel(panel http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if !directLocalRequest(r) {
			http.Error(w, "请在运行服务的电脑上使用本机地址管理连接", 403)
			return
		}
		panel(w, r)
	}
}
