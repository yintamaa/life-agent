package node

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/gorilla/websocket"
	"github.com/yintamaa/life-agent/internal/node/persona"
)

// Optional, read-only compatibility check. It never resumes or sends to any thread.
func TestLocalControlDiscovery(t *testing.T) {
	if os.Getenv("LIFEAGENT_CHECK_LOCAL") != "1" {
		t.Skip("requires local CLI registrations")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	s := outsideScanner{control: true}
	list := s.scan(ctx)
	var peer, loaded, active int
	for _, o := range list {
		if o.Control == nil {
			continue
		}
		if o.Runtime == "claude-code" {
			peer++
			continue
		}
		if o.turnID != "" {
			active++
		}
		w, err := dialCodex(ctx, s.codexSocket())
		if err != nil {
			t.Fatal(err)
		}
		if err = w.inventory.Check(ctx, w.call, o.SessionID); err == nil {
			loaded++
		} else {
			t.Log(err)
		}
		w.conn.Close()
	}
	t.Log("listed", len(list), "peer sockets", peer, "loaded threads", loaded, "turn IDs", active)
}

// Reads model metadata only. Never attach to, resume or submit a user's thread.
func TestLocalReadOnlyCodexEffort(t *testing.T) {
	if os.Getenv("LIFEAGENT_CHECK_LOCAL") != "1" {
		t.Skip("requires local CLI registrations")
	}
	ctx, cancel := context.WithTimeout(t.Context(), 15*time.Second)
	defer cancel()
	s := outsideScanner{control: true}
	var loaded, selectable, working, active, missing, changed, enabled, disabled int
	for _, o := range s.scan(ctx) {
		if o.Runtime != "codex" || o.Control == nil || !o.Control.supports("effort") {
			continue
		}
		w, err := dialCodex(ctx, s.codexSocket())
		if err != nil {
			t.Fatal(err)
		}
		c := &codexClient{codexWire: w, id: o.SessionID, join: &joinedSession{}}
		if err := w.inventory.Check(ctx, w.call, o.SessionID); err == nil {
			loaded++
			v, err := c.effort(ctx)
			if err != nil {
				t.Error("failed to read current model metadata")
			} else if v.Model != "" && len(v.Levels) > 0 {
				selectable++
				if v.TurnSwitching != nil {
					if *v.TurnSwitching {
						enabled++
					} else {
						disabled++
					}
				}
			}
			if o.State == OutsideWorking {
				working++
				if turn := persona.Call(w.call).ActiveTurn(ctx, o.SessionID); turn != "" {
					active++
					if o.turnID == "" {
						missing++
					} else if turn != o.turnID {
						changed++
					}
				}
			}
		}
		w.conn.Close()
	}
	t.Log("loaded", loaded, "with levels", selectable, "working", working, "active turn IDs", active, "missing from file tail", missing, "different from file", changed, "turn switching enabled", enabled, "disabled", disabled)
	if loaded == 0 {
		t.Skip("no active Codex window")
	}
	if selectable == 0 {
		t.Fatal("no catalog matched a loaded session")
	}
}

func TestOutsideClaudeControl(t *testing.T) {
	ctx := context.Background()
	root, err := os.MkdirTemp("/tmp", "la-control-")
	if err != nil {
		t.Fatal(err)
	}
	defer os.RemoveAll(root)
	t.Setenv("CLAUDE_CONFIG_DIR", root)
	t.Setenv(EnvTaskID, "")
	f := fixture(t)
	n := &Node{}
	s := &n.outside
	s.claudeDir = root
	s.codexDir = f.codexDir
	s.procs = f.procs
	s.held = f.held
	sock := filepath.Join(root, "102.sock")
	path := filepath.Join(root, "projects", "repo", sidIdle+".jsonl")
	writeFile(t, path, "")
	reg := filepath.Join(root, "sessions", "102.json")
	writeFile(t, reg, fmt.Sprintf(`{"pid":102,"sessionId":"%s","kind":"interactive","status":"idle","peerProtocol":1,"messagingSocketPath":"%s"}`, sidIdle, sock))
	ln, err := net.Listen("unix", sock)
	if err != nil {
		t.Fatal(err)
	}
	defer ln.Close()
	os.Chmod(sock, 0600)
	cmd := ControlRequest{ID: "claude:" + sidIdle, Action: "attach"}
	if n.ControlOutside(ctx, cmd) == nil {
		t.Fatal("control must be opt-in")
	}
	s.control = true
	if err := n.ControlOutside(ctx, cmd); err != nil {
		t.Fatal(err)
	}
	j := s.joined[cmd.ID]
	defer j.stop()
	cmd.Lease = j.lease
	cmd.Text = "检查结果"
	go func() {
		c, err := ln.Accept()
		if err != nil {
			return
		}
		defer c.Close()
		var m struct {
			Session  string `json:"session_id"`
			Priority string
			Message  struct{ Content string }
		}
		json.NewDecoder(c).Decode(&m)
		if m.Session != sidIdle || m.Priority != "next" || !strings.Contains(m.Message.Content, "检查结果") {
			return
		}
		b, _ := json.Marshal(map[string]string{"type": "queue-operation", "content": m.Message.Content})
		os.WriteFile(path, append(b, '\n'), 0600)
	}()
	cmd.Action = "send"
	cmd.State = OutsideWorking
	if err := n.ControlOutside(ctx, cmd); err == nil || !strings.Contains(err.Error(), "状态已变化") {
		t.Fatalf("stale steer should not start a turn: %v", err)
	}
	cmd.State = OutsideIdle
	if err := n.ControlOutside(ctx, cmd); err != nil {
		t.Fatal(err)
	}
	for _, act := range []string{"allow", "deny", "answer"} {
		out := make(chan string, 1)
		tool := "Bash"
		if act == "answer" {
			tool = "AskUserQuestion"
		}
		go func() {
			var b bytes.Buffer
			RunOutsideHook(strings.NewReader(fmt.Sprintf(`{"session_id":"%s","hook_event_name":"PermissionRequest","tool_name":"%s","tool_input":{"questions":[{"question":"哪个？"}]}}`, sidIdle, tool)), &b)
			out <- b.String()
		}()
		deadline := time.Now().Add(2 * time.Second)
		cmd.Request = ""
		for time.Now().Before(deadline) {
			for _, o := range s.scan(ctx) {
				if o.ID == cmd.ID && len(o.Control.Pending) > 0 {
					cmd.Request = o.Control.Pending[0].ID
				}
			}
			if cmd.Request != "" {
				break
			}
			time.Sleep(time.Millisecond * 10)
		}
		cmd.Action = act
		cmd.Answers = map[string]string{"哪个？": "第一个"}
		if err := n.ControlOutside(ctx, cmd); err != nil {
			t.Fatal(err)
		}
		if n.ControlOutside(ctx, cmd) == nil {
			t.Fatal("duplicate approval")
		}
		if v := <-out; !strings.Contains(v, act) {
			t.Fatalf("%s: %s", act, v)
		}
	}
	cmd.Action = "detach"
	if err := n.ControlOutside(ctx, cmd); err != nil {
		t.Fatal(err)
	}
	cmd.Action = "send"
	if n.ControlOutside(ctx, cmd) == nil {
		t.Fatal("detached control accepted")
	}
}

func codexProtocolServer(t *testing.T) (string, <-chan rpcMessage) {
	t.Helper()
	root, err := os.MkdirTemp("/tmp", "la-cx-")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { os.RemoveAll(root) })
	path := filepath.Join(root, "app.sock")
	ln, err := net.Listen("unix", path)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.Chmod(path, 0600); err != nil {
		ln.Close()
		t.Fatal(err)
	}
	wire := make(chan rpcMessage, 12)
	srv := http.Server{Handler: http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		up := websocket.Upgrader{}
		c, e := up.Upgrade(w, r, nil)
		if e != nil {
			return
		}
		defer c.Close()
		status, effort := "idle", "low"
		var delayed json.RawMessage
		for {
			var msg rpcMessage
			if c.ReadJSON(&msg) != nil {
				return
			}
			var result any = map[string]any{}
			switch msg.Method {
			case "initialized":
				continue
			case "initialize":
			case "thread/loaded/list":
				result = map[string]any{"data": []string{tidLive, tidExec}}
			case "thread/resume", "thread/read":
				var args struct{ ThreadID string }
				json.Unmarshal(msg.Params, &args)
				result = map[string]any{"thread": map[string]any{"id": args.ThreadID, "model": "example", "reasoningEffort": effort, "status": map[string]string{"type": status}}}
			case "experimentalFeature/list":
				var args struct{ ThreadID string }
				json.Unmarshal(msg.Params, &args)
				result = map[string]any{"data": []any{map[string]any{"name": "step_model_switching", "enabled": args.ThreadID == tidLive}}}
			case "model/list":
				result = json.RawMessage(`{"data":[{"model":"example","supportedReasoningEfforts":[{"reasoningEffort":"low"},{"reasoningEffort":"high"}]}]}`)
			case "thread/turns/list":
				result = json.RawMessage(`{"data":[{"id":"turn-one","status":"inProgress"}]}`)
			case "thread/settings/update", "turn/settings/update":
				var args struct{ ThreadID, TurnID, Effort string }
				json.Unmarshal(msg.Params, &args)
				wire <- msg
				if msg.Method == "thread/settings/update" && args.ThreadID == tidLive && args.TurnID == "" {
					effort = args.Effort
				} else if args.TurnID == "turn-one" && args.ThreadID == tidLive && args.Effort == "low" {
					result = map[string]string{"status": "applied"}
				} else {
					result = map[string]string{"status": "notApplied"}
				}
			case "test/delay":
				delayed = msg.ID
				wire <- msg
				continue
			case "test/release":
				c.WriteJSON(map[string]any{"id": msg.ID, "result": "second"})
				c.WriteJSON(map[string]any{"id": delayed, "result": "first"})
				continue
			case "skills/list":
				result = json.RawMessage(`{"data":[{"cwd":"/repo","skills":[{"name":"ok","enabled":true,"path":"/skills/ok"},{"name":"hidden","enabled":false,"path":"/disabled"}]}]}`)
			case "thread/queue/add":
				var args struct {
					ClientUserMessageID string
					Input               []struct{ Text string }
				}
				json.Unmarshal(msg.Params, &args)
				wire <- msg
				if args.Input[0].Text == "reject" {
					c.WriteJSON(map[string]any{"id": msg.ID, "error": map[string]string{"message": "unsupported"}})
					continue
				}
				if args.Input[0].Text == "wrong" {
					args.ClientUserMessageID = "different"
				}
				result = map[string]any{"queuedSubmission": map[string]string{"id": "queued", "clientUserMessageId": args.ClientUserMessageID}}
			case "turn/steer":
				result = map[string]any{"turnId": "turn-one"}
				wire <- msg
			case "turn/start":
				result = map[string]any{"turn": map[string]string{"id": "turn-one"}}
				status = "active"
				c.WriteJSON(map[string]any{"id": 43, "method": "item/commandExecution/requestApproval", "params": map[string]string{"threadId": tidLive, "command": "make test"}})
				wire <- msg
			case "":
				wire <- msg
				continue
			default:
				wire <- msg
			}
			c.WriteJSON(map[string]any{"id": msg.ID, "result": result})
		}
	})}
	go srv.Serve(ln)
	t.Cleanup(func() { srv.Close() })
	return path, wire
}

func TestOutsideCodexProtocol(t *testing.T) {
	path, wire := codexProtocolServer(t)
	ctx, cancel := context.WithTimeout(context.Background(), 4*time.Second)
	defer cancel()
	j := &joinedSession{wake: func() {}, pending: map[string]waitingPrompt{}}
	pool := new(codexPool)
	if c, e := pool.join(ctx, path, tidDone, "", j); e == nil {
		c.close()
		t.Fatal("joined unloaded thread")
	}
	c, err := pool.join(ctx, path, tidLive, "/repo", j)
	if err != nil {
		t.Fatal(err)
	}
	defer c.close()
	other, err := pool.join(ctx, path, tidExec, "/other", &joinedSession{wake: func() {}, pending: map[string]waitingPrompt{}})
	if err != nil || other.codexWire != c.codexWire {
		t.Fatal("connection not shared", err)
	}
	wait := make(chan string, 1)
	go func() {
		var answer string
		_ = c.call(ctx, "test/delay", nil, &answer)
		wait <- answer
	}()
	select {
	case <-wire:
	case <-ctx.Done():
		t.Fatal("no delayed request")
	}
	var answer string
	if err := other.call(ctx, "test/release", nil, &answer); err != nil || answer != "second" || <-wait != "first" {
		t.Fatal("mixed RPC responses", err)
	}
	if v, err := other.effort(ctx); err != nil || v.TurnSwitching == nil || *v.TurnSwitching || len(v.Levels) != 2 {
		t.Fatal("disabled turn feature must preserve future options", err)
	}
	unsupported := ControlRequest{Action: "turn_effort", Model: "example", PreviousEffort: "low", Effort: "high", State: OutsideWorking, TurnID: "turn-one"}
	if err := other.updateEffort(ctx, unsupported); err == nil || !strings.Contains(err.Error(), "本轮调整") {
		t.Fatal("disabled thread allowed a turn settings write", err)
	}
	other.close()
	if msg := <-wire; msg.Method != "thread/unsubscribe" || !strings.Contains(string(msg.Params), tidExec) {
		t.Fatal(msg)
	}
	set := ControlRequest{Action: "thread_effort", Model: "example", PreviousEffort: "low", Effort: "high", State: OutsideIdle}
	for _, field := range []string{"stale", "unsupported", "other-model", "mixed"} {
		wrong := set
		switch field {
		case "stale":
			wrong.PreviousEffort = "high"
		case "unsupported":
			wrong.Effort = "unknown"
		case "other-model":
			wrong.Model = "other"
		case "mixed":
			wrong.Text = "unrelated"
		}
		if c.updateEffort(ctx, wrong) == nil {
			t.Fatal("accepted", field)
		}
	}
	if err := c.updateEffort(ctx, set); err != nil {
		t.Fatal(err)
	}
	if msg := <-wire; msg.Method != "thread/settings/update" || strings.Contains(string(msg.Params), "turnId") {
		t.Fatal("wrong settings scope", msg.Method)
	}
	if v, err := c.effort(ctx); err != nil || v.Thread != "high" || len(v.Levels) != 2 || v.TurnSwitching == nil || !*v.TurnSwitching {
		t.Fatal("incorrect settings readback", v, err)
	}
	o := OutsideSession{State: OutsideIdle}
	cmd := ControlRequest{Action: "send", Text: "hi"}
	if err = c.act(ctx, cmd, o, persona.Start); err != nil {
		t.Fatal(err)
	}
	if (<-wire).Method != "turn/start" {
		t.Fatal("wrong method")
	}
	j.mu.Lock()
	p := j.pending["43"]
	j.native.Turn = "turn-one"
	j.mu.Unlock()
	set = ControlRequest{Action: "turn_effort", Model: "example", PreviousEffort: "high", Effort: "low", State: OutsideWorking, TurnID: "turn-one"}
	if c.updateEffort(ctx, set) == nil {
		t.Fatal("changed level while awaiting approval")
	}
	if err = j.resolve(ControlRequest{Action: "allow", Request: p.ID}); err != nil {
		t.Fatal(err)
	}
	select {
	case v := <-wire:
		if string(v.ID) != "43" || !strings.Contains(string(v.Result), "accept") {
			t.Fatal(v)
		}
	case <-ctx.Done():
		t.Fatal("no approval reply")
	}
	o.State = OutsideWorking
	o.turnID = "turn-one"
	wrong := set
	wrong.TurnID = "previous-turn"
	if c.updateEffort(ctx, wrong) == nil {
		t.Fatal("accepted a stale turn")
	}
	denied := set
	denied.Effort = "high"
	if c.updateEffort(ctx, denied) == nil {
		t.Fatal("trusted a refused settings receipt")
	}
	if msg := <-wire; msg.Method != "turn/settings/update" {
		t.Fatal(msg.Method)
	}
	if v, err := c.effort(ctx); err != nil || v.AppliedTurn != "" {
		t.Fatal("recorded a denied change")
	}
	if err := c.updateEffort(ctx, set); err != nil {
		t.Fatal(err)
	}
	if msg := <-wire; msg.Method != "turn/settings/update" {
		t.Fatal(msg.Method)
	}
	if v, err := c.effort(ctx); err != nil || v.AppliedTurn != o.turnID || v.AppliedEffort != "low" || v.Thread != "high" {
		t.Fatal("turn override leaked into a future turn", v, err)
	}
	for _, pair := range [][2]string{{"send", "turn/steer"}, {"interrupt", "turn/interrupt"}} {
		cmd.Action = pair[0]
		if err = c.act(ctx, cmd, o, persona.Route(pair[1])); err != nil {
			t.Fatal(err)
		}
		if msg := <-wire; msg.Method != pair[1] || !strings.Contains(string(msg.Params), o.turnID) {
			t.Fatal(msg.Method)
		}
	}
	skills, err := c.skills(ctx)
	if err != nil || len(skills) != 1 || skills[0].Name != "ok" {
		t.Fatal(skills, err)
	}
	png := "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="
	for _, text := range []string{" exact ", "wrong", "reject"} {
		err := c.act(ctx, ControlRequest{Action: "queue", Skill: skills[0].ID, Images: []string{png}, Text: text}, o, persona.Queue)
		if (err == nil) != (text == " exact ") {
			t.Fatal(text, err)
		}
		msg := <-wire
		var args struct {
			Input               []struct{ Type, Name, Path, URL, Text string }
			ClientUserMessageID string
		}
		json.Unmarshal(msg.Params, &args)
		if msg.Method != "thread/queue/add" || args.ClientUserMessageID == "" || len(args.Input) != 3 || args.Input[0].Text != text || args.Input[1].URL != png || args.Input[2].Path != "/skills/ok" {
			t.Fatal("wrong native input", string(msg.Params))
		}
	}
	if _, err := c.input(ctx, ControlRequest{Skill: "/etc/passwd"}); err == nil {
		t.Fatal("accepted arbitrary path")
	}
	if _, err := c.input(ctx, ControlRequest{Images: []string{"file:///tmp/secret"}}); err == nil {
		t.Fatal("accepted arbitrary image")
	}
	select {
	case msg := <-wire:
		t.Fatal("unexpected fallback", msg)
	default:
	}
	c.prompt(rpcMessage{ID: json.RawMessage("9"), Method: "item/tool/requestUserInput", Params: json.RawMessage(`{"threadId":"` + tidLive + `","questions":[{"id":"a","question":"why"}]}`)})
	j.mu.Lock()
	q := j.pending["9"]
	j.mu.Unlock()
	if len(q.Questions) != 1 {
		t.Fatal("question missing")
	}
	c.prompt(rpcMessage{Method: "serverRequest/resolved", Params: json.RawMessage(`{"threadId":"` + tidLive + `","requestId":9}`)})
	if j.resolve(ControlRequest{Action: "answer", Request: q.ID, Answers: map[string]string{"a": "yes"}}) == nil {
		t.Fatal("stale prompt accepted")
	}
}

func TestOutsideNativeStream(t *testing.T) {
	j := &joinedSession{lease: "lease", wake: func() {}, pending: map[string]waitingPrompt{}}
	c := &codexClient{id: tidLive, join: j}
	j.cx = c
	n := &Node{}
	n.outside.control = true
	n.outside.joined = map[string]*joinedSession{"test": j}
	event := func(method, data string) {
		c.event(rpcMessage{Method: method, Params: json.RawMessage(`{"threadId":"` + tidLive + `",` + data + `}`)})
	}
	q := NativeQuery{ID: "test", Lease: "old"}
	if _, err := n.NativeView(context.Background(), q); err == nil {
		t.Fatal("accepted stale lease")
	}
	q.Lease = j.lease
	read := func() NativeView {
		v, err := n.NativeView(context.Background(), q)
		if err != nil {
			t.Fatal(err)
		}
		return v
	}
	event("turn/started", `"turn":{"id":"t1","startedAt":1234}`)
	event("item/agentMessage/delta", `"turnId":"t1","itemId":"a","delta":"甲"`)
	event("item/agentMessage/delta", `"turnId":"t1","itemId":"a","delta":"乙"`)
	event("item/agentMessage/delta", `"turnId":"stale","itemId":"a","delta":"丙"`)
	if v := read(); v.Text != "甲乙" || v.Turn != "t1" || v.Item != "a" {
		t.Fatal(v)
	}
	event("item/completed", `"turnId":"t1","item":{"id":"a"}`)
	event("item/started", `"turnId":"t1","item":{"id":"b","type":"fileChange"}`)
	if v := read(); v.Text != "" || v.Tool != "修改文件" || v.Revision != 2 {
		t.Fatal(v)
	}
	event("turn/completed", `"turn":{"id":"t1"}`)
	event("item/agentMessage/delta", `"turnId":"t1","itemId":"a","delta":"old"`)
	if v := read(); v.Text != "" || v.Tool != "" || v.Turn != "" {
		t.Fatal(v)
	}
}
