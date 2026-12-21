package node

import (
	"context"
	"encoding/json"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"sync/atomic"
	"testing"
	"time"

	"github.com/gorilla/websocket"
)

func TestOutsideRecoverOnlySubscriptions(t *testing.T) {
	dir, err := os.MkdirTemp("/tmp", "la-rejoin-")
	if err != nil {
		t.Fatal(err)
	}
	defer os.RemoveAll(dir)
	n := &Node{}
	s := &n.outside
	s.control = true
	s.codexDir = dir
	s.joined = map[string]*joinedSession{}
	if err := os.MkdirAll(filepath.Dir(s.codexSocket()), 0700); err != nil {
		t.Fatal(err)
	}
	ln, err := net.Listen("unix", s.codexSocket())
	if err != nil {
		t.Fatal(err)
	}
	defer ln.Close()
	os.Chmod(s.codexSocket(), 0600)
	var resumes atomic.Int32
	connections := make(chan *websocket.Conn, 4)
	srv := http.Server{Handler: http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		up := websocket.Upgrader{}
		ws, e := up.Upgrade(w, r, nil)
		if e != nil {
			return
		}
		defer ws.Close()
		connections <- ws
		for {
			var m rpcMessage
			if ws.ReadJSON(&m) != nil {
				return
			}
			var reply any = map[string]any{}
			switch m.Method {
			case "initialized":
				continue
			case "initialize":
			case "thread/loaded/list":
				reply = map[string]any{"data": []string{tidLive}}
			case "thread/resume":
				resumes.Add(1)
				reply = map[string]any{"thread": map[string]any{"id": tidLive, "status": map[string]string{"type": "active"}}}
			case "thread/turns/list":
				reply = json.RawMessage(`{"data":[{"id":"current","status":"inProgress"}]}`)
			default:
				t.Errorf("unexpected replay %s", m.Method)
			}
			ws.WriteJSON(map[string]any{"id": m.ID, "result": reply})
		}
	})}
	go srv.Serve(ln)
	defer srv.Close()
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	id := "codex:" + tidLive
	list := []OutsideSession{{ID: id, Runtime: "codex", SessionID: tidLive, State: OutsideWorking, Control: controlFor("app-server")}}
	j, err := s.connect(ctx, list[0])
	if err != nil {
		t.Fatal(err)
	}
	s.joined[id] = j
	drop := func(j *joinedSession) {
		(<-connections).Close()
		select {
		case <-j.done:
		case <-ctx.Done():
			t.Fatal(ctx.Err())
		}
		s.decorate(list, s.joined)
		if list[0].Control.Reconnect == "" || list[0].Control.Lease != "" {
			t.Fatal("no recovery state")
		}
	}
	drop(j)
	s.rejoin(ctx, list)
	s.recoveryWG.Wait()
	s.decorate(list, s.joined)
	current := s.joined[id]
	if current == nil || current.lease == j.lease || list[0].Control.TurnID != "current" || resumes.Load() != 2 {
		t.Fatal("did not restore the exact live turn with a new lease")
	}
	drop(current)
	cmd := ControlRequest{ID: id, Action: "detach", Request: "expired"}
	if n.ControlOutside(ctx, cmd) == nil {
		t.Fatal("accepted stale cancel")
	}
	cmd.Request = list[0].Control.Reconnect
	if err := n.ControlOutside(ctx, cmd); err != nil {
		t.Fatal(err)
	}
	s.rejoin(ctx, list)
	s.recoveryWG.Wait()
	if resumes.Load() != 2 || len(s.retries) != 0 {
		t.Fatal("rejoined after cancellation")
	}
}

func TestOutsideClaudeRejoinBoundToOriginalProcess(t *testing.T) {
	dir, err := os.MkdirTemp("/tmp", "la-claude-")
	if err != nil {
		t.Fatal(err)
	}
	defer os.RemoveAll(dir)
	path := filepath.Join(dir, "123.sock")
	peer, err := net.Listen("unix", path)
	if err != nil {
		t.Fatal(err)
	}
	defer peer.Close()
	if err := os.Chmod(path, 0600); err != nil {
		t.Fatal(err)
	}
	s := &outsideScanner{control: true, claudeDir: dir, joined: map[string]*joinedSession{}}
	o := OutsideSession{ID: "claude:" + sidWork, SessionID: sidWork, Runtime: "claude-code", State: OutsideIdle, PID: 123, StartedAt: time.Now(), peer: path}
	list := []OutsideSession{o}
	s.decorate(list, s.joined)
	ctx := context.Background()
	j, err := s.connect(ctx, list[0])
	if err != nil {
		t.Fatal(err)
	}
	s.joined[o.ID] = j
	defer j.stop()
	s.decorate(list, s.joined)
	if list[0].Control.Lease == "" || !list[0].Control.supports("relay") {
		t.Fatal("missing initial lease")
	}
	// Removing the path leaves the original listener alive but unreachable.
	if err := os.Remove(approvalPath(dir, sidWork)); err != nil {
		t.Fatal(err)
	}
	s.decorate(list, s.joined)
	if list[0].Control.Reconnect == "" || list[0].Control.Lease != "" {
		t.Fatal("not retrying")
	}
	list[0].StartedAt = o.StartedAt.Add(time.Minute)
	s.rejoin(ctx, list)
	s.recoveryWG.Wait()
	if s.joined[o.ID] != nil {
		t.Fatal("changed registration was accepted")
	}
	list[0].StartedAt = o.StartedAt
	s.rejoin(ctx, list)
	s.recoveryWG.Wait()
	current := s.joined[o.ID]
	if current == nil || current.lease == j.lease || !current.socketAlive() {
		t.Fatal("listener not restored")
	}
	defer current.stop()
	if current.owner.available() || len(current.pending) != 0 {
		t.Fatal("carried over stale plugin identity")
	}
}
