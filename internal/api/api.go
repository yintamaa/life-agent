// Package api serves the JSON API, the SSE change feed and the embedded SPA.
//
// Multi-device consistency model (see docs/competitive-analysis.md §4):
//   - The hub is the single source of truth; devices are views.
//   - Every visible change stamps the conversation with a hub-wide change_seq.
//     SSE events carry it as their id, so a reconnecting EventSource sends
//     Last-Event-ID and is told immediately if it missed anything;
//     GET /api/changes?since=N returns the delta (or reset=true).
//   - read/done take the version the client saw (seen_at); newer messages
//     are never swallowed by a stale device.
//   - send takes an Idempotency-Key; retries replay the first result.
//   - A subscriber that can't keep up is disconnected rather than silently
//     dropped, so it reconnects and catches up.
package api

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io/fs"
	"log/slog"
	"mime"
	"net"
	"net/http"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/yintamaa/life-agent/internal/connector/device"
	"github.com/yintamaa/life-agent/internal/extension"
	"github.com/yintamaa/life-agent/internal/node"
	"github.com/yintamaa/life-agent/internal/push"
	"github.com/yintamaa/life-agent/internal/store"
	"github.com/yintamaa/life-agent/internal/work"
	connector "github.com/yintamaa/life-agent/pkg/channel"
	"github.com/yintamaa/life-agent/pkg/configedit"
	"github.com/yintamaa/life-agent/pkg/pairing"
)

// Server wires HTTP handlers to the store and connectors.
type Server struct {
	WorkspaceRegistry *node.WorkspaceRegistry // only for the local legacy executor during a Hub-only upgrade

	Draining         <-chan struct{} // close long-lived streams without cancelling ordinary HTTP requests
	ConnectionChecks func() []pairing.Check
	WorkspaceName    func() string
	WorkspaceScope   func() string
	writes           sync.RWMutex
	handingOver      bool

	EditSettings func(*configedit.Change) (configedit.Snapshot, error)
	inbox        inboxModel
	GitHubToken  string
	manageMu     sync.Mutex
	Controls     map[string]*connector.Control
	Store        *store.Store
	Connectors   map[string]connector.Connector
	Statuses     map[string]*connector.Status
	Static       fs.FS // web/dist; may be nil
	Auth         *Authenticator
	Work         *work.Manager    // nil when agent orchestration is disabled
	Push         *push.Service    // nil when push is disabled
	Feed         *push.Feed       // notification stream for the Android app; nil when push is disabled
	Device       *device.Receiver // SMS / notifications reported by phones; nil when disabled

	mu   sync.Mutex
	subs map[*subscriber]struct{}
	kick chan string
}

type subscriber struct {
	peer string // HTTP/1 only: browser connection slots are shared across tabs
	ch   chan event
	gone chan struct{} // closed when the hub drops a slow subscriber
}

type event struct {
	Seq    int64  `json:"seq"`
	Source string `json:"source"`
}

// NewServer creates a server; call Notify on any data/status change.
func NewServer(st *store.Store, conns map[string]connector.Connector, stats map[string]*connector.Status, static fs.FS) *Server {
	s := &Server{Controls: map[string]*connector.Control{}, Store: st, Connectors: conns, Statuses: stats, Static: static,
		subs: map[*subscriber]struct{}{}, kick: make(chan string, 256)}
	go s.fanout()
	return s
}

// Notify schedules a "changed" SSE event (coalesced to <= 2/s).
func (s *Server) Notify(source string) {
	select {
	case s.kick <- source:
	default: // a flush is already pending; it will carry the latest seq
	}
}

func (s *Server) fanout() {
	t := time.NewTicker(500 * time.Millisecond)
	defer t.Stop()
	pending := map[string]bool{}
	for {
		select {
		case src := <-s.kick:
			pending[src] = true
		case <-t.C:
			if len(pending) == 0 {
				continue
			}
			seq, err := s.Store.CommittedSeq(context.Background())
			if err != nil {
				slog.Warn("sse: read seq", "err", err)
				continue
			}
			s.mu.Lock()
			for src := range pending {
				for sub := range s.subs {
					select {
					case sub.ch <- event{Seq: seq, Source: src}:
					default:
						// Never drop silently: disconnect, the client resumes
						// with Last-Event-ID and refetches.
						delete(s.subs, sub)
						close(sub.gone)
					}
				}
			}
			s.mu.Unlock()
			pending = map[string]bool{}
		}
	}
}

// Handler returns the root handler.
func (s *Server) Handler() http.Handler { return s.handler(false) }

// PrepareUpgrade cannot interrupt a submission, even while a client is
// still uploading the body. A failed check must leave the Hub writable.
func (s *Server) PrepareUpgrade(check func() error) error {
	if !s.writes.TryLock() {
		return errors.New("工作台正在接收或处理提交，请在操作完成后重试")
	}
	defer s.writes.Unlock()
	if err := check(); err != nil {
		return err
	}
	s.handingOver = true
	return nil
}

// TrackWrites covers both the workbench and the separate pairing routes.
// Streaming GET requests reconnect and must not prevent a handover.
func (s *Server) TrackWrites(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.Method {
		case http.MethodGet, http.MethodHead, http.MethodOptions:
		default:
			s.writes.RLock()
			defer s.writes.RUnlock()
			if s.handingOver {
				writeErr(w, http.StatusServiceUnavailable, "工作台正在更新，此次操作未提交，请在重连后重试")
				return
			}
		}
		next.ServeHTTP(w, r)
	})
}

// PhoneHandler is mounted strictly behind pairlink's TLS and per-phone
// credential checks. It confers a workbench identity, never local admin.
func (s *Server) PhoneHandler() func(bool, http.ResponseWriter, *http.Request) {
	handler := s.handler(true)
	return func(manage bool, w http.ResponseWriter, r *http.Request) {
		handler.ServeHTTP(w, r.WithContext(context.WithValue(r.Context(), phoneGrant{}, manage)))
	}
}

type phoneGrant struct{}

func isPhone(r *http.Request) bool {
	_, paired := r.Context().Value(phoneGrant{}).(bool)
	return paired
}

func phoneManager(r *http.Request) bool {
	enabled, _ := r.Context().Value(phoneGrant{}).(bool)
	return enabled
}

func canManage(r *http.Request) bool { return directLocalRequest(r) || phoneManager(r) }

func (s *Server) handler(phone bool) http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /api/sources", s.sources)
	mux.HandleFunc("GET /api/counts", s.counts)
	mux.HandleFunc("GET /api/settings", workbenchManagement(s.settings))
	mux.HandleFunc("POST /api/settings", workbenchManagement(s.settings))
	mux.HandleFunc("GET /api/triage", s.triageSettings)
	mux.HandleFunc("GET /api/personal-todos", s.personalTodos)
	mux.HandleFunc("POST /api/personal-todos", s.personalTodos)
	mux.HandleFunc("GET /api/priorities", s.priorities)
	mux.HandleFunc("POST /api/priorities", s.priorities)
	mux.HandleFunc("POST /api/priorities/capture", workbenchManagement(s.priorityCapture))
	mux.HandleFunc("GET /api/triage/models", workbenchManagement(s.triageModels))
	mux.HandleFunc("POST /api/triage", workbenchManagement(s.triageSettings))
	mux.HandleFunc("GET /api/conversations", s.conversations)
	mux.HandleFunc("GET /api/conversations/{id}", func(w http.ResponseWriter, r *http.Request) {
		c, err := s.Store.ConversationDetail(r.Context(), r.PathValue("id"))
		if err != nil {
			notFoundOr500(w, err)
			return
		}
		c.CanSend = s.canSendTo(c.Conversation)
		writeJSON(w, c)
	})
	mux.HandleFunc("GET /api/conversations/{id}/messages", s.messages)
	mux.HandleFunc("GET /api/conversations/{id}/emotions", s.emotions)
	mux.HandleFunc("GET /api/conversations/{id}/messages/{message}/images/{index}", s.image)
	mux.HandleFunc("GET /api/conversations/{id}/messages/{message}/video", s.video)
	mux.HandleFunc("POST /api/conversations/{id}/read", s.read)
	mux.HandleFunc("POST /api/conversations/{id}/done", s.done)
	mux.HandleFunc("POST /api/conversations/{id}/send", s.send)
	mux.HandleFunc("GET /api/changes", s.changes)
	mux.HandleFunc("GET /api/search", s.search)
	mux.HandleFunc("GET /api/events", s.events)
	mux.HandleFunc("GET /api/whoami", s.whoami)
	s.registerConnections(mux)
	s.registerWork(mux)
	s.registerAutomation(mux)
	s.registerPush(mux)
	s.registerDevice(mux)
	s.registerAssistant(mux)
	s.registerStudio(mux)
	mux.HandleFunc("/api/", func(w http.ResponseWriter, r *http.Request) { writeErr(w, http.StatusNotFound, "not found") })
	if s.Static != nil {
		mux.Handle("/", spa(s.Static))
	}
	protected := s.TrackWrites(mux)
	var h http.Handler = protected
	if phone {
		h = http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			_, pattern := mux.Handler(r)
			if pattern == "GET /api/node" || strings.HasSuffix(pattern, " /api/device/connect") {
				http.NotFound(w, r)
				return
			}
			r.RemoteAddr = "paired-phone"
			// This label is for display only. Only pairlink can issue phoneGrant.
			platform := "android"
			if strings.HasPrefix(r.UserAgent(), "LifeAgentIOS/") {
				platform = "ios"
			}
			protected.ServeHTTP(w, r.WithContext(context.WithValue(r.Context(), ctxKey{}, platform)))
		})
	} else if s.Auth != nil {
		h = s.Auth.Middleware(h)
	}
	return logRequests(h)
}

func writeJSON(w http.ResponseWriter, v any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	_ = json.NewEncoder(w).Encode(v)
}

func writeErr(w http.ResponseWriter, code int, msg string) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(code)
	_ = json.NewEncoder(w).Encode(map[string]string{"error": msg})
}

func parseTime(s string) time.Time {
	t, _ := time.Parse(time.RFC3339Nano, s)
	return t
}

func atoi(s string) int { n, _ := strconv.Atoi(s); return n }

func (s *Server) sources(w http.ResponseWriter, r *http.Request) {
	type source struct {
		connector.SourceStatus
		CanSend     bool           `json:"can_send"`
		ManualSend  bool           `json:"manual_send,omitempty"`
		CanStart    bool           `json:"can_start,omitempty"`
		CanLogin    bool           `json:"can_login,omitempty"`
		SendBlocked string         `json:"send_blocked,omitempty"`
		Counts      map[string]int `json:"counts,omitempty"`
	}
	var counts map[string]map[string]int
	if r.URL.Query().Get("counts") == "1" {
		var err error
		counts, err = s.Store.SourceCounts(r.Context())
		if err != nil {
			writeErr(w, 500, err.Error())
			return
		}
	}
	out := make([]source, 0, len(s.Statuses))
	for _, st := range s.Statuses {
		snap := st.Snapshot()
		row := source{SourceStatus: snap, CanSend: s.canSend(snap.ID), Counts: counts[snap.ID]}
		if s.manualSend(snap.ID, r) {
			row.ManualSend, row.CanSend = true, true
		}
		if control := s.Controls[snap.ID]; control != nil && !control.Running() {
			row.CanStart = canManage(r)
		}
		if ext, ok := s.Connectors[snap.ID].(*extension.Archive); ok && ext.LoginAvailable() && ext.NeedsLogin() {
			row.CanLogin = canManage(r)
		}
		if gate, ok := s.Connectors[snap.ID].(interface{ SendBlockedReason() string }); ok && !row.CanSend {
			row.SendBlocked = gate.SendBlockedReason()
		}
		out = append(out, row)
		delete(counts, snap.ID)
	}
	// Disconnected archives remain browsable and never accept sends.
	for id, c := range counts {
		platform, _, _ := strings.Cut(id, ":")
		name := id + " · 历史"
		if id == extension.LarkxSource {
			platform = connector.PlatformFeishu
			name = "飞书（LarkAgentX）· 历史"
		}
		out = append(out, source{SourceStatus: connector.SourceStatus{ID: id, Name: name, Platform: platform, State: connector.StateDisabled}, Counts: c})
	}
	order := map[string]int{connector.PlatformWeChat: 0, connector.PlatformFeishu: 1, connector.PlatformQQ: 2, connector.PlatformDiscord: 3, connector.PlatformTelegram: 4, connector.PlatformSlack: 5, connector.PlatformIMessage: 6, connector.PlatformMail: 7,
		connector.PlatformSMS: 8, connector.PlatformNotification: 9, connector.PlatformWeCom: 10, connector.PlatformDingTalk: 11, connector.PlatformExtension: 12}
	sort.Slice(out, func(i, j int) bool {
		if order[out[i].Platform] != order[out[j].Platform] {
			return order[out[i].Platform] < order[out[j].Platform]
		}
		return out[i].ID < out[j].ID
	})
	writeJSON(w, out)
}

func (s *Server) counts(w http.ResponseWriter, r *http.Request) {
	c, err := s.Store.Counts(r.Context())
	if err != nil {
		writeErr(w, 500, err.Error())
		return
	}
	if s.Work != nil {
		if c["memory_pending"], c["dev_pending"], err = s.Store.StudioCounts(r.Context()); err != nil {
			writeErr(w, 500, err.Error())
			return
		}
		if c["workflow_waiting"], err = s.Store.WaitingWorkflows(r.Context()); err != nil {
			writeErr(w, 500, err.Error())
			return
		}
		if c["tasks_active"], c["approvals"], err = s.Store.WorkCounts(r.Context()); err != nil {
			writeErr(w, 500, err.Error())
			return
		}
		if c["tasks_automatic"], err = s.Store.AutomaticCount(r.Context()); err != nil {
			writeErr(w, 500, err.Error())
			return
		}
		if c["notes_needs"], c["notes_open"], err = s.Store.NoteCounts(r.Context()); err != nil {
			writeErr(w, 500, err.Error())
			return
		}
		// Main conversations are intentionally absent from the task feeds.
		// Their outstanding questions still belong on Today and in its badge.
		c["assistant_questions"] = 0
		if main, ok := s.Work.Main(r.Context()); ok && !main.Team.Retired {
			c["assistant_questions"] = len(main.Team.Questions)
		}
	}
	writeJSON(w, c)
}

func (s *Server) conversations(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	view := q.Get("view")
	if view == "" {
		view = "all"
	}
	sources := q["source"]
	if len(sources) == 1 && sources[0] == "" {
		sources = nil
	}
	rows, err := s.Store.Inbox(r.Context(), view, sources, parseTime(q.Get("before")), q.Get("before_id"), atoi(q.Get("limit")))
	if err != nil {
		writeErr(w, 400, err.Error())
		return
	}
	s.fillCanSend(rows)
	writeJSON(w, rows)
}

func (s *Server) fillCanSend(rows []store.ConversationRow) {
	for i := range rows {
		rows[i].CanSend = s.canSendTo(rows[i].Conversation)
	}
}

func (s *Server) canSendTo(conv connector.Conversation) bool {
	if m := s.Controls[conv.Source]; m != nil && !m.Running() {
		return false
	}
	if g, ok := s.Connectors[conv.Source].(interface{ CanSendTo(string) bool }); ok {
		return g.CanSendTo(conv.NativeID)
	}
	return s.canSend(conv.Source)
}

func (s *Server) canSend(source string) bool {
	if m := s.Controls[source]; m != nil && !m.Running() {
		return false
	}
	c, ok := s.Connectors[source]
	if !ok {
		return false
	}
	type gate interface{ CanSend() bool }
	if g, ok := c.(gate); ok {
		return g.CanSend()
	}
	_, ok = c.(connector.Sender)
	return ok
}

func (s *Server) changes(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	since, _ := strconv.ParseInt(q.Get("since"), 10, 64)
	rows, cur, reset, err := s.Store.Changes(r.Context(), since, atoi(q.Get("limit")))
	if err != nil {
		writeErr(w, 500, err.Error())
		return
	}
	s.fillCanSend(rows)
	if rows == nil {
		rows = []store.ConversationRow{}
	}
	writeJSON(w, map[string]any{"seq": cur, "reset": reset, "conversations": rows})
}

// Keep optional remote lookups off the chat history loading path.
func (s *Server) emotions(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	conv, err := s.Store.ConversationDetail(ctx, r.PathValue("id"))
	if err != nil {
		notFoundOr500(w, err)
		return
	}
	ext, ok := s.Connectors[conv.Source].(*extension.Archive)
	if !ok || conv.Source != extension.LarkxSource {
		writeJSON(w, struct{}{})
		return
	}
	rows, err := s.Store.MessagePage(ctx, conv.ID, time.Time{}, r.URL.Query().Get("before_id"), 50)
	if err != nil {
		writeErr(w, 500, "无法读取消息")
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	writeJSON(w, ext.Emotions(ctx, conv.Conversation, rows))
}

func (s *Server) messages(w http.ResponseWriter, r *http.Request) {
	// A saved deep link must follow the same visibility rules as the inbox.
	if _, err := s.Store.ConversationDetail(r.Context(), r.PathValue("id")); err != nil {
		notFoundOr500(w, err)
		return
	}
	q := r.URL.Query()
	msgs, err := s.Store.MessagePage(r.Context(), r.PathValue("id"), parseTime(q.Get("before")), q.Get("before_id"), atoi(q.Get("limit")))
	if err != nil {
		writeErr(w, 500, err.Error())
		return
	}
	writeJSON(w, msgs)
}

// seenAt reads the optional {"seen_at": RFC3339} body.
func seenAt(r *http.Request) time.Time {
	var body struct {
		SeenAt string `json:"seen_at"`
	}
	if r.ContentLength != 0 {
		_ = json.NewDecoder(http.MaxBytesReader(nil, r.Body, 4<<10)).Decode(&body)
	}
	return parseTime(body.SeenAt)
}

func (s *Server) read(w http.ResponseWriter, r *http.Request) {
	err := s.Store.MarkRead(r.Context(), r.PathValue("id"), seenAt(r))
	if errors.Is(err, sql.ErrNoRows) {
		writeErr(w, 404, "conversation not found")
		return
	} else if err != nil {
		writeErr(w, 500, err.Error())
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (s *Server) done(w http.ResponseWriter, r *http.Request) {
	err := s.Store.MarkDone(r.Context(), r.PathValue("id"), seenAt(r))
	switch {
	case errors.Is(err, store.ErrStale):
		writeErr(w, http.StatusConflict, err.Error())
	case errors.Is(err, sql.ErrNoRows):
		writeErr(w, 404, "conversation not found")
	case err != nil:
		writeErr(w, 500, err.Error())
	default:
		w.WriteHeader(http.StatusNoContent)
	}
}

func (s *Server) send(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Receipt     bool   `json:"receipt"`
		Fingerprint string `json:"fingerprint"`
		ReplyTo     string `json:"reply_to"`
		Text        string `json:"text"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 64<<10)).Decode(&body); err != nil || strings.TrimSpace(body.Text) == "" {
		writeErr(w, 400, "text required")
		return
	}
	conv, err := s.Store.GetConversation(r.Context(), r.PathValue("id"))
	if errors.Is(err, sql.ErrNoRows) {
		writeErr(w, 404, "conversation not found")
		return
	} else if err != nil {
		writeErr(w, 500, err.Error())
		return
	}
	snd, ok := s.Connectors[conv.Source].(connector.Sender)
	manual := body.Fingerprint != ""
	if manual && (!s.manualSend(conv.Source, r) || r.Header.Get("X-Lifeagent-Admin") != "1") {
		writeErr(w, http.StatusForbidden, "请在本机重新检查飞书发送权限")
		return
	}
	if !ok || (!manual && !s.canSendTo(conv)) {
		writeErr(w, http.StatusNotImplemented, connector.ErrSendUnsupported.Error())
		return
	}

	send := snd.Send
	var replyID string
	if body.ReplyTo != "" {
		replier, ok := snd.(connector.Replier)
		if manual && !snd.(*extension.Archive).CanReplyManual(conv.NativeID) || !manual && !ok {
			writeErr(w, 501, "该渠道不支持引用回复")
			return
		}
		target, err := s.Store.MessageTarget(r.Context(), conv, body.ReplyTo)
		if err != nil {
			notFoundOr500(w, err)
			return
		}
		if manual && target.Type == connector.TypeSystem {
			writeErr(w, 400, "不能回复系统消息")
			return
		}
		replyID = target.ID
		if !manual {
			send = func(ctx context.Context, chat, text string) error { return replier.Reply(ctx, chat, target.ID, text) }
		}
	}

	// Idempotency: the same key always yields the first request's outcome,
	// so a client retrying after a network blip never double-sends.
	key := strings.TrimSpace(r.Header.Get("Idempotency-Key"))
	if _, ext := snd.(*extension.Archive); ext && key == "" {
		writeErr(w, http.StatusBadRequest, "发送扩展消息需要 Idempotency-Key")
		return
	}
	if key != "" {
		key = conv.ID + "|" + key
		digest := sha256.Sum256([]byte(replyID + "\x00" + body.Text))
		prev, err := s.Store.BeginBoundOp(r.Context(), key, hex.EncodeToString(digest[:]))
		if errors.Is(err, store.ErrOpMismatch) {
			writeErr(w, http.StatusConflict, err.Error())
			return
		}
		if err != nil {
			writeErr(w, 500, err.Error())
			return
		}
		if prev != nil {
			w.Header().Set("Idempotent-Replayed", "true")
			switch {
			case prev.Status == 0:
				writeErr(w, http.StatusConflict, "同一条消息正在发送中")
			case prev.Status == http.StatusNoContent:
				w.WriteHeader(http.StatusNoContent)
			default:
				writeErr(w, prev.Status, prev.Body)
			}
			return
		}
	}
	// Don't let a client disconnect abort a send that may already be in flight.
	ctx, cancel := context.WithTimeout(context.WithoutCancel(r.Context()), 30*time.Second)
	defer cancel()
	status, msg := http.StatusNoContent, ""
	var ref string
	if manual {
		ref, err = snd.(*extension.Archive).SendManual(ctx, conv.NativeID, replyID, body.Text, key, body.Fingerprint)
	} else if keyed, ok := snd.(connector.KeyedSender); ok && key != "" {
		err = keyed.SendOnce(ctx, conv.NativeID, replyID, body.Text, key)
	} else {
		err = send(ctx, conv.NativeID, body.Text)
	}
	if err != nil {
		status, msg = http.StatusBadGateway, err.Error()
		if errors.Is(err, extension.ErrDeliveryUnknown) {
			status = http.StatusGatewayTimeout
		} else if errors.Is(err, connector.ErrSendUnsupported) {
			status = http.StatusNotImplemented
		}
	}
	if key != "" {
		if err := s.Store.FinishOp(context.WithoutCancel(ctx), key, status, msg); err != nil {
			slog.Warn("idempotency receipt", "err", err)
		}
	}
	if status != http.StatusNoContent {
		writeErr(w, status, msg)
		return
	}
	// Match the eventual archive row by ID, even for consecutive identical texts.
	if body.Receipt && manual && conv.Source == extension.LarkxSource && ref != "" && len(ref) <= 512 {
		writeJSON(w, map[string]string{"message_id": connector.ConvID(conv.ID, base64.RawURLEncoding.EncodeToString([]byte(ref)))})
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (s *Server) search(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	hits, err := s.Store.Search(r.Context(), q.Get("q"), atoi(q.Get("limit")))
	if err != nil {
		writeErr(w, 500, err.Error())
		return
	}
	writeJSON(w, hits)
}

func (s *Server) whoami(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, map[string]string{"user": UserFrom(r.Context())})
}

func (s *Server) events(w http.ResponseWriter, r *http.Request) {
	fl, ok := w.(http.Flusher)
	if !ok {
		writeErr(w, 500, "streaming unsupported")
		return
	}
	w.Header().Set("Content-Type", "text/event-stream")
	w.Header().Set("Cache-Control", "no-cache")
	w.Header().Set("X-Accel-Buffering", "no")
	sub := &subscriber{ch: make(chan event, 32), gone: make(chan struct{})}
	// Old tabs can reconnect together after a hub restart. Reserve HTTP/1
	// connections for normal API calls even before they reload the new UI.
	if r.ProtoMajor == 1 {
		host, _, err := net.SplitHostPort(r.RemoteAddr)
		if err != nil {
			host = r.RemoteAddr
		}
		sub.peer = host + "\x00" + r.Host + "\x00" + r.UserAgent()
	}
	s.mu.Lock()
	if sub.peer != "" {
		active := 0
		for other := range s.subs {
			if other.peer == sub.peer {
				active++
			}
		}
		if active >= 4 {
			s.mu.Unlock()
			// After EOF, EventSource waits before reconnecting. The socket
			// can serve regular requests in the meantime. Refresh even when
			// only unsequenced state (such as agent status) has changed.
			_, _ = w.Write([]byte("retry: 10000\nevent: changed\ndata: {}\n\n"))
			return
		}
	}
	s.subs[sub] = struct{}{}
	s.mu.Unlock()
	defer func() {
		s.mu.Lock()
		delete(s.subs, sub)
		s.mu.Unlock()
	}()

	write := func(ev event) {
		b, _ := json.Marshal(ev)
		_, _ = w.Write([]byte("id: " + strconv.FormatInt(ev.Seq, 10) + "\nevent: changed\ndata: " + string(b) + "\n\n"))
		fl.Flush()
	}
	_, _ = w.Write([]byte("retry: 3000\n\n"))
	cur, err := s.Store.CommittedSeq(r.Context())
	if err != nil {
		return
	}
	// Resume: EventSource re-sends the last id it saw. If anything changed
	// meanwhile, tell the client right away so it refetches.
	last := r.Header.Get("Last-Event-ID")
	if last == "" {
		last = r.URL.Query().Get("since")
	}
	if n, err := strconv.ParseInt(last, 10, 64); err == nil && n != cur {
		write(event{Seq: cur, Source: ""})
	} else {
		_, _ = w.Write([]byte("id: " + strconv.FormatInt(cur, 10) + "\n: ok\n\n"))
		fl.Flush()
	}
	ping := time.NewTicker(25 * time.Second)
	defer ping.Stop()
	for {
		select {
		case <-r.Context().Done():
			return
		case <-s.Draining:
			return
		case <-sub.gone:
			return
		case ev := <-sub.ch:
			write(ev)
		case <-ping.C:
			_, _ = w.Write([]byte(": ping\n\n"))
			fl.Flush()
		}
	}
}

func init() {
	// PWA manifest; Go's mime table doesn't know it (would be octet-stream).
	_ = mime.AddExtensionType(".webmanifest", "application/manifest+json")
}

// spa serves static files and falls back to index.html for client routes.
func spa(root fs.FS) http.Handler {
	files := http.FileServer(http.FS(root))
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		p := strings.TrimPrefix(r.URL.Path, "/")
		if p != "" {
			if _, err := fs.Stat(root, p); err == nil {
				files.ServeHTTP(w, r)
				return
			}
		}
		b, err := fs.ReadFile(root, "index.html")
		if err != nil {
			http.Error(w, "前端未构建：cd web && pnpm install && pnpm build", http.StatusNotFound)
			return
		}
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		_, _ = w.Write(b)
	})
}

func logRequests(h http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		start := time.Now()
		h.ServeHTTP(w, r)
		if strings.HasPrefix(r.URL.Path, "/api/") && r.URL.Path != "/api/events" {
			slog.Debug("http", "method", r.Method, "path", r.URL.Path, "dur", time.Since(start))
		}
	})
}
