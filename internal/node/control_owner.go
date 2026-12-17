package node

import (
	"context"
	"encoding/json"
	"errors"
	"net"
	"net/http"
	"strings"
	"time"
)

type ownerPIDKey struct{}

func ownerContext(ctx context.Context, conn net.Conn) context.Context {
	u, ok := conn.(*net.UnixConn)
	if !ok {
		return ctx
	}
	raw, err := u.SyscallConn()
	if err != nil {
		return ctx
	}
	var pid int
	if raw.Control(func(fd uintptr) { pid = socketPID(int(fd)) }) != nil {
		return ctx
	}
	return context.WithValue(ctx, ownerPIDKey{}, pid)
}

type ownerDelivery struct {
	Turn    string `json:"turn,omitempty"`
	ID      string `json:"id"`
	Session string `json:"session"`
	Text    string `json:"text"`
	Expires int64  `json:"expires"`
	ack     chan bool
}
type ownerBridge struct {
	turn   string
	seen   time.Time
	send   chan *ownerDelivery
	active *ownerDelivery
}

// The permission hook runs as a separate process. Owner input is stricter:
// only the registered Claude process itself may collect a single delivery.
func (j *joinedSession) ownerHTTP(w http.ResponseWriter, r *http.Request, id string) {
	var req struct {
		Session, ID, Turn string
		Accepted          bool
	}
	if j.pid <= 0 || r.Context().Value(ownerPIDKey{}) != j.pid || r.Method != "POST" ||
		json.NewDecoder(http.MaxBytesReader(w, r.Body, 1024)).Decode(&req) != nil || req.Session != id {
		w.WriteHeader(403)
		return
	}
	switch r.URL.Path {
	case "/owner/poll":
		j.mu.Lock()
		fresh := !j.owner.available() || j.owner.turn != req.Turn
		j.owner.turn = req.Turn
		j.owner.seen = time.Now()
		j.mu.Unlock()
		if fresh {
			j.wake()
		}
		select {
		case m := <-j.owner.send:
			if m.Expires <= time.Now().UnixMilli() {
				w.WriteHeader(204)
				return
			}
			json.NewEncoder(w).Encode(m)
		case <-r.Context().Done():
		case <-time.After(3 * time.Second):
			w.WriteHeader(204)
		}
	case "/owner/ack":
		j.mu.Lock()
		defer j.mu.Unlock()
		m := j.owner.active
		if m == nil || m.ID != req.ID {
			w.WriteHeader(409)
			return
		}
		j.owner.active = nil
		m.ack <- req.Accepted
		w.WriteHeader(204)
	default:
		w.WriteHeader(404)
	}
}
func (b *ownerBridge) available() bool { return time.Since(b.seen) < 8*time.Second }

func (j *joinedSession) submitOwner(ctx context.Context, id, text, turn string) error {
	if strings.HasPrefix(strings.TrimSpace(text), "/") {
		return errors.New("请在原窗口执行斜杠命令")
	}
	ctx, cancel := context.WithTimeout(ctx, 12*time.Second)
	defer cancel()
	deadline, _ := ctx.Deadline()
	m := &ownerDelivery{Turn: turn, ID: nonce(), Text: text, Session: id, Expires: deadline.UnixMilli(), ack: make(chan bool, 1)}
	j.mu.Lock()
	if !j.owner.available() || j.owner.active != nil || (turn != "" && turn != j.owner.turn) {
		j.mu.Unlock()
		return errors.New("Claude 本人输入插件未就绪")
	}
	j.owner.active = m
	j.mu.Unlock()
	defer func() { j.mu.Lock(); j.owner.active = nil; j.mu.Unlock() }()
	select {
	case j.owner.send <- m:
	case <-ctx.Done():
		return errors.New("插件未取走请求，已取消")
	case <-j.done:
		return errors.New("会话已断开")
	}
	select {
	case ok := <-m.ack:
		if !ok {
			return errors.New("Claude 未接受操作，请检查原窗口")
		}
		return nil
	case <-ctx.Done():
	case <-j.done:
	}
	return errors.New("未收到 Claude 回执，请核对原窗口，勿重复提交")
}
