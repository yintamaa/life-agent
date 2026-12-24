package node

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"syscall"
	"time"

	"github.com/yintamaa/life-agent/pkg/localproc"
)

func sendPeer(ctx context.Context, o OutsideSession, r ControlRequest, path, dir string) error {
	priority := "next"
	text := r.Text
	if r.Action == "interrupt" {
		priority = "now"
		text = "请立即停止上一轮，不要继续执行任何操作，只回复已停止。"
	}
	if strings.HasPrefix(strings.TrimSpace(text), "/") {
		return errors.New("Claude 消息通道不支持斜杠命令")
	}
	trace := "life-agent-" + nonce()[:12]
	body := "<cross-session-message from-name=\"life-agent\">\n[" + trace + "]\n" + strings.ReplaceAll(text, "</", "<\\/") + "\n</cross-session-message>"
	id := nonce()
	uuid := fmt.Sprintf("%s-%s-4%s-8%s-%s", id[:8], id[8:12], id[13:16], id[17:20], id[20:])
	msg := map[string]any{"type": "user", "msgV": 1, "msg_id": uuid, "session_id": o.SessionID, "priority": priority, "message": map[string]string{"role": "user", "content": body}}
	var offset int64
	if f, err := os.Stat(path); err == nil {
		offset = f.Size()
	}
	conn, err := (&net.Dialer{}).DialContext(ctx, "unix", o.peer)
	if err != nil {
		return errors.New("Claude 消息通道不可达")
	}
	conn.SetWriteDeadline(time.Now().Add(2 * time.Second))
	enc := json.NewEncoder(conn)
	enc.SetEscapeHTML(false)
	err = enc.Encode(msg)
	conn.Close()
	if err != nil {
		return errors.New("写入中断，送达状态未知，请检查原窗口")
	}
	// A successful socket write is not a delivery receipt. Look only for this
	// random marker in newly appended queue/peer records, never retry a write.
	wait, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	for {
		if path == "" {
			paths, _ := filepath.Glob(filepath.Join(dir, "projects", "*", o.SessionID+".jsonl"))
			if len(paths) > 0 {
				path = paths[0]
			}
		}
		if f, err := os.Open(path); err == nil {
			f.Seek(offset, io.SeekStart)
			found := false
			eachLine(io.LimitReader(f, 8<<20), func(_ int64, b []byte) bool {
				found = bytes.Contains(b, []byte(trace)) && (bytes.Contains(b, []byte(`"queue-operation"`)) || bytes.Contains(b, []byte(`"peer"`)))
				return !found
			})
			f.Close()
			if found {
				return nil
			}
		}
		select {
		case <-wait.Done():
			return errors.New("Claude 未确认收取，可能在等本机许可。请检查原窗口，勿重复发送")
		case <-time.After(200 * time.Millisecond):
		}
	}
}

type claudePermission struct {
	Session string         `json:"session_id"`
	Event   string         `json:"hook_event_name"`
	Tool    string         `json:"tool_name"`
	Input   map[string]any `json:"tool_input"`
}

// OutsideSettings can be passed to claude --settings without editing global hooks.
func OutsideSettings(exe string) string {
	b, _ := json.Marshal(map[string]any{"hooks": map[string]any{"PermissionRequest": []any{map[string]any{"matcher": "*", "hooks": []any{map[string]any{"type": "command", "command": shellQuote(exe) + " outside-hook", "timeout": 100}}}}}})
	return string(b)
}

func approvalPath(dir, id string) string {
	if path := filepath.Join(dir, "life-agent", id+".sock"); len(path) < 104 && ValidOutsideID(id) {
		return path
	}
	return filepath.Join(dir, "life-agent", fmt.Sprintf("%x", sha256.Sum256([]byte(id)))[:24]+".sock")
}

// RunOutsideHook is an optional PermissionRequest hook. No response means
// Claude retains its own prompt. Never grant anything on transport failure.
func RunOutsideHook(stdin io.Reader, stdout io.Writer) {
	if os.Getenv(EnvTaskID) != "" {
		return
	}
	var ev claudePermission
	if json.NewDecoder(io.LimitReader(stdin, 2<<20)).Decode(&ev) != nil || !ValidOutsideID(ev.Session) || ev.Event != "PermissionRequest" || ev.Tool == "" {
		return
	}
	dir := os.Getenv("CLAUDE_CONFIG_DIR")
	if dir == "" {
		home, _ := os.UserHomeDir()
		dir = filepath.Join(home, ".claude")
	}
	path := approvalPath(dir, ev.Session)
	if !privateSocket(path) {
		return
	}
	cl := http.Client{Timeout: 92 * time.Second, Transport: &http.Transport{DialContext: func(ctx context.Context, _, _ string) (net.Conn, error) {
		return (&net.Dialer{Timeout: time.Second}).DialContext(ctx, "unix", path)
	}}}
	b, _ := json.Marshal(ev)
	res, err := cl.Post("http://local/permission", "application/json", bytes.NewReader(b))
	if err != nil {
		return
	}
	defer res.Body.Close()
	var r ControlRequest
	if res.StatusCode != 200 || json.NewDecoder(res.Body).Decode(&r) != nil {
		return
	}
	d := map[string]any{}
	switch r.Action {
	case "allow":
		if ev.Tool == "AskUserQuestion" {
			return
		}
		d["behavior"] = "allow"
	case "deny":
		d["behavior"] = "deny"
		d["message"] = "用户拒绝了该操作"
	case "answer":
		if ev.Tool != "AskUserQuestion" || len(r.Answers) == 0 || ev.Input == nil {
			return
		}
		ev.Input["answers"] = r.Answers
		d["behavior"] = "allow"
		d["updatedInput"] = ev.Input
	default:
		return
	}
	json.NewEncoder(stdout).Encode(map[string]any{"hookSpecificOutput": map[string]any{"hookEventName": ev.Event, "decision": d}})
}

func (j *joinedSession) listenClaude(dir, id string) error {
	path := approvalPath(dir, id)
	if err := localproc.PrivateDir(filepath.Dir(path), true); err != nil {
		return err
	}
	if privateSocket(path) {
		c, err := net.DialTimeout("unix", path, time.Second)
		if err == nil {
			c.Close()
			return errors.New("该会话已由其他节点接管")
		}
		if errors.Is(err, syscall.ECONNREFUSED) {
			os.Remove(path)
		}
	}
	ln, err := net.Listen("unix", path)
	if err != nil {
		return err
	}
	if err = localproc.ProtectSocket(path); err != nil {
		ln.Close()
		return err
	}
	original, err := os.Lstat(path)
	if err != nil {
		ln.Close()
		return err
	}
	// Closing an old listener must never unlink a replacement socket.
	ln.(*net.UnixListener).SetUnlinkOnClose(false)
	j.socketAlive = func() bool {
		fi, err := os.Lstat(path)
		return err == nil && os.SameFile(original, fi) && privateSocket(path)
	}
	j.owner.send = make(chan *ownerDelivery)
	srv := http.Server{ConnContext: ownerContext, ReadTimeout: 5 * time.Second, Handler: http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if strings.HasPrefix(r.URL.Path, "/owner/") {
			j.ownerHTTP(w, r, id)
			return
		}
		var ev claudePermission
		if json.NewDecoder(http.MaxBytesReader(w, r.Body, 2<<20)).Decode(&ev) != nil || ev.Session != id || ev.Event != "PermissionRequest" || ev.Tool == "" {
			w.WriteHeader(400)
			return
		}
		b, _ := json.MarshalIndent(ev.Input, "", "  ")
		if len(b) > 64<<10 {
			w.WriteHeader(204)
			return
		}
		p := OutsidePrompt{ID: nonce(), Title: ev.Tool, Detail: string(b)}
		if ev.Tool == "AskUserQuestion" {
			var q struct {
				Questions []struct {
					Question string
					Options  []struct{ Label string }
				}
			}
			if json.Unmarshal(b, &q) != nil || len(q.Questions) == 0 {
				w.WriteHeader(204)
				return
			}
			for _, item := range q.Questions {
				question := OutsideQuestion{ID: item.Question, Question: item.Question}
				for _, v := range item.Options {
					question.Options = append(question.Options, v.Label)
				}
				p.Questions = append(p.Questions, question)
			}
		}
		ch := make(chan ControlRequest, 1)
		j.mu.Lock()
		j.pending[p.ID] = waitingPrompt{p, func(r ControlRequest) error { ch <- r; return nil }}
		j.mu.Unlock()
		j.wake()
		defer func() { j.mu.Lock(); delete(j.pending, p.ID); j.mu.Unlock(); j.wake() }()
		select {
		case reply := <-ch:
			json.NewEncoder(w).Encode(reply)
		case <-r.Context().Done():
		case <-time.After(90 * time.Second):
			w.WriteHeader(204)
		}
	})}
	done := make(chan struct{})
	j.done = done
	j.stop = func() {
		srv.Close()
		ln.Close()
		if j.socketAlive() {
			os.Remove(path)
		}
	}
	go func() { defer close(done); srv.Serve(ln) }()
	return nil
}
