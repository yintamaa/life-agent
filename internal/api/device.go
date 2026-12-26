package api

import (
	"crypto/rand"
	"encoding/json"
	"errors"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/yintamaa/life-agent/internal/connector/device"
	"github.com/yintamaa/life-agent/internal/push"
)

// Device endpoints, used by the Android app:
//
//	POST /api/device/ingest   {device, items:[…]}  → {stored, skipped}
//	GET  /api/device/stream   SSE of notifications ("notify" events), id "<epoch>-<seq>"
//	POST /api/device/test     test only the live stream identified by its hello
//	GET  /api/device/info     what the hub supports, for the app's setup screen
func (s *Server) registerDevice(mux *http.ServeMux) {
	mux.HandleFunc("GET /api/device/connect", phoneConnect)
	mux.HandleFunc("POST /api/device/connect", phoneConnect)
	mux.HandleFunc("POST /api/device/ingest", s.deviceIngest)
	mux.HandleFunc("GET /api/device/stream", s.deviceStream)
	mux.HandleFunc("POST /api/device/test", s.deviceTest)
	mux.HandleFunc("GET /api/device/info", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		status := map[string]any{
			"ingest":  s.Device != nil,
			"stream":  s.Feed != nil,
			"user":    UserFrom(r.Context()),
			"manage":  phoneManager(r),
			"pairing": directLocalRequest(r),
		}
		if s.WorkspaceName != nil && (isPhone(r) || directLocalRequest(r)) {
			status["workspace"] = s.WorkspaceName()
		}
		if s.WorkspaceScope != nil && directLocalRequest(r) && !isPhone(r) {
			status["workspaceScope"] = s.WorkspaceScope()
		}
		if s.ConnectionChecks != nil {
			status["checks"] = s.ConnectionChecks()
		}
		writeJSON(w, status)
	})
}

// Keep the existing /api/push/test broadcast API for older clients. A
// mobile test must never fall through to a broadcast, even on an older Hub.
func (s *Server) deviceTest(w http.ResponseWriter, r *http.Request) {
	if s.Feed == nil {
		writeErr(w, http.StatusServiceUnavailable, "工作台未开启提醒")
		return
	}
	var b struct{ Target string }
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1024)).Decode(&b); err != nil || b.Target == "" {
		writeErr(w, http.StatusBadRequest, "请选择当前连接")
		return
	}
	id := rand.Text()
	if !s.Feed.TestDevice(b.Target, push.Notification{
		Title: "工作台提醒测试", Body: "这台手机已收到测试通知。点此回到今天。",
		Kind: "test", Tag: "test", URL: "#/today", Data: map[string]string{"test_id": id},
	}) {
		writeErr(w, http.StatusConflict, "手机连接已变化或繁忙，请稍后重试")
		return
	}
	writeJSON(w, map[string]string{"test_id": id})
}

func (s *Server) deviceIngest(w http.ResponseWriter, r *http.Request) {
	if s.Device == nil {
		writeErr(w, http.StatusServiceUnavailable, "hub 未开启设备接入（config.yaml 的 device.enabled）")
		return
	}
	var b device.Batch
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4<<20)).Decode(&b); err != nil {
		// Too large is not malformed: the app halves the batch on 413 and
		// only gives up on an item that is rejected on its own.
		var tooBig *http.MaxBytesError
		if errors.As(err, &tooBig) {
			writeErr(w, http.StatusRequestEntityTooLarge, "请求过大，请分批上报")
			return
		}
		// "reject" tells the app this is the hub's verdict on the content (drop
		// the item), not a proxy's generic error (keep the queue).
		w.Header().Set("Content-Type", "application/json; charset=utf-8")
		w.WriteHeader(http.StatusBadRequest)
		_ = json.NewEncoder(w).Encode(map[string]any{"error": "bad json", "reject": true})
		return
	}
	res, err := s.Device.Ingest(r.Context(), b)
	switch {
	case errors.Is(err, device.ErrNotRunning):
		writeErr(w, http.StatusServiceUnavailable, err.Error())
	case errors.Is(err, device.ErrTooMany):
		writeErr(w, http.StatusRequestEntityTooLarge, err.Error())
	case err != nil:
		writeErr(w, 500, err.Error())
	default:
		writeJSON(w, res)
	}
}

// streamPing keeps proxies and the phone's read timeout from closing an idle stream.
var streamPing = 25 * time.Second

func (s *Server) deviceStream(w http.ResponseWriter, r *http.Request) {
	if s.Feed == nil {
		writeErr(w, http.StatusServiceUnavailable, "推送未启用")
		return
	}
	fl, ok := w.(http.Flusher)
	if !ok {
		writeErr(w, 500, "streaming unsupported")
		return
	}
	// Resume point: "<epoch>-<seq>". A different epoch means the hub restarted
	// and its history starts over, so replay everything it has. No id at all
	// is a fresh install: start from now, don't replay old notifications.
	after := s.Feed.Seq()
	last := r.Header.Get("Last-Event-ID")
	if last == "" {
		last = r.URL.Query().Get("last")
	}
	if ep, seq, ok := strings.Cut(last, "-"); ok {
		if e, err := strconv.ParseInt(ep, 10, 64); err == nil && e == s.Feed.Epoch() {
			if n, err := strconv.ParseInt(seq, 10, 64); err == nil {
				after = n
			}
		} else {
			after = 0
		}
	}
	missed, ch, target, cancel := s.Feed.SubscribeDevice(after)
	defer cancel()

	w.Header().Set("Content-Type", "text/event-stream")
	w.Header().Set("Cache-Control", "no-cache")
	w.Header().Set("X-Accel-Buffering", "no")
	epoch := strconv.FormatInt(s.Feed.Epoch(), 10)
	write := func(e push.Entry) bool {
		b, _ := json.Marshal(e.N)
		id := ""
		if e.Seq > 0 { // ephemeral tests must not rewind Last-Event-ID
			id = "id: " + epoch + "-" + strconv.FormatInt(e.Seq, 10) + "\n"
		}
		_, err := w.Write([]byte(id + "event: notify\ndata: " + string(b) + "\n\n"))
		fl.Flush()
		return err == nil
	}
	// Tell the app where it stands even when nothing is pending, so it can
	// persist the resume point right away.
	hello, _ := json.Marshal(map[string]string{"test_target": target})
	_, _ = w.Write([]byte("retry: 5000\nid: " + epoch + "-" + strconv.FormatInt(after, 10) + "\nevent: hello\ndata: " + string(hello) + "\n\n"))
	fl.Flush()
	for _, e := range missed {
		if !write(e) {
			return
		}
	}
	ping := time.NewTicker(streamPing)
	defer ping.Stop()
	for {
		select {
		case <-s.Draining:
			return
		case <-r.Context().Done():
			return
		case e, ok := <-ch:
			if !ok {
				return // too slow; the app reconnects and replays
			}
			if !write(e) {
				return
			}
		case <-ping.C:
			if _, err := w.Write([]byte(": ping\n\n")); err != nil {
				return
			}
			fl.Flush()
		}
	}
}
