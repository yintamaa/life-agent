package agent

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"strings"
	"sync"
	"time"
)

var errTurnEnded = errors.New("本轮已结束，请作为新消息发送")

// Claude's stream-json input goes to its own live message queue. Stop
// accepting input on the first result and drain already submitted lines.
func runInputs(ctx context.Context, cmd *exec.Cmd, s Spec, consume func([]byte)) error {
	in, err := cmd.StdinPipe()
	if err != nil {
		return err
	}
	var mu sync.Mutex
	closed := false
	closeInput := func() {
		mu.Lock()
		defer mu.Unlock()
		if !closed {
			closed = true
			s.PublishInput(nil)
			in.Close()
		}
	}
	defer closeInput()
	send := func(ctx context.Context, text string) error {
		mu.Lock()
		defer mu.Unlock()
		if closed {
			return errTurnEnded
		}
		if deadline, ok := ctx.Deadline(); ok {
			if pipe, ok := in.(*os.File); ok {
				_ = pipe.SetWriteDeadline(deadline)
				defer pipe.SetWriteDeadline(time.Time{})
			}
		}
		if err := ctx.Err(); err != nil {
			return err
		}
		return json.NewEncoder(in).Encode(map[string]any{"type": "user", "uuid": NewSessionID(), "message": map[string]string{"role": "user", "content": text}})
	}
	// The first prompt may exceed the pipe buffer. Start the reader first.
	start := make(chan error, 1)
	go func() { start <- send(ctx, s.Prompt) }()
	initialized, answered := false, false
	err = runJSONL(ctx, cmd, func(line []byte) {
		var v struct{ Type, Subtype string }
		if json.Unmarshal(line, &v) == nil {
			if v.Type == "system" && v.Subtype == "init" && !initialized && !answered {
				initialized = true
				s.PublishInput(send)
			}
			if v.Type == "result" {
				answered = true
				closeInput()
			}
		}
		consume(line)
	})
	if cmd.Process == nil {
		in.Close()
	}
	if first := <-start; err == nil && first != nil {
		err = first
	}
	if !answered && err == nil {
		return errors.New("Claude Code 未返回结果")
	}
	return err
}

type nativeRequest struct {
	ID             json.RawMessage
	Method         string
	Params, Result json.RawMessage
	Error          *struct{ Message string }
}

type followup struct {
	text string
	ack  chan error
}

// The foreground Codex owns a private stdio app-server for a single turn.
// Only the native thread ID persists. No desktop or outside thread is joined.
func (c *Codex) runInteractive(ctx context.Context, s Spec, emit func(Event)) (err error) {
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	cmd := exec.CommandContext(ctx, c.path(), "app-server")
	cmd.Dir = s.Workdir
	cmd.Env = append(os.Environ(), s.Env...)
	in, err := cmd.StdinPipe()
	if err != nil {
		return err
	}
	out, err := cmd.StdoutPipe()
	if err != nil {
		return err
	}
	if err = cmd.Start(); err != nil {
		return err
	}
	defer func() { cancel(); in.Close(); _ = cmd.Wait() }()
	messages := make(chan nativeRequest, 16)
	go func() {
		defer close(messages)
		sc := bufio.NewScanner(out)
		sc.Buffer(nil, 32<<20)
		for sc.Scan() {
			var m nativeRequest
			if json.Unmarshal(sc.Bytes(), &m) != nil {
				continue
			}
			select {
			case messages <- m:
			case <-ctx.Done():
				return
			}
		}
	}()
	enc := json.NewEncoder(in)
	call := func(id int, method string, p any) error {
		return enc.Encode(map[string]any{"id": id, "method": method, "params": p})
	}
	if err = call(1, "initialize", map[string]any{"clientInfo": map[string]string{"name": "life_agent", "version": "1"}}); err != nil {
		return err
	}
	startup := time.NewTimer(45 * time.Second)
	defer startup.Stop()
	var thread, turn, answer string
	requests := make(chan followup)
	defer s.PublishInput(nil)
	steer := func(caller context.Context, text string) error {
		r := followup{text, make(chan error, 1)}
		select {
		case requests <- r:
		case <-caller.Done():
			return caller.Err()
		case <-ctx.Done():
			return errTurnEnded
		}
		select {
		case e := <-r.ack:
			return e
		case <-ctx.Done():
		case <-caller.Done():
		}
		select {
		case e := <-r.ack:
			return e
		default:
			return errors.New("未确认追加是否成功，请查看本轮回复，避免重复发送")
		}
	}
	seq := 3
	pending := map[string]chan error{}
	input := func(text string) []any {
		return []any{map[string]any{"type": "text", "text": text, "text_elements": []any{}}}
	}
	type decision struct {
		id      json.RawMessage
		allowed bool
	}
	decisions := make(chan decision)
	for {
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-startup.C:
			return errors.New("Codex 启动回合超时")
		case r := <-requests:
			seq++
			pending[fmt.Sprint(seq)] = r.ack
			if err = call(seq, "turn/steer", map[string]any{"threadId": thread, "expectedTurnId": turn, "input": input(r.text)}); err != nil {
				return err
			}
		case d := <-decisions:
			v := "decline"
			if d.allowed {
				v = "accept"
			}
			if err = enc.Encode(map[string]any{"id": d.id, "result": map[string]string{"decision": v}}); err != nil {
				return err
			}
		case m, ok := <-messages:
			if !ok {
				return errors.New("Codex 服务连接已断开")
			}
			if m.Method == "" {
				id := string(m.ID)
				if ch := pending[id]; ch != nil {
					var e error
					if m.Error != nil {
						e = errors.New(m.Error.Message)
					} else if len(m.Result) == 0 {
						e = errors.New("未收到追加回执")
					}
					ch <- e
					delete(pending, id)
					continue
				}
				if m.Error != nil {
					return errors.New(m.Error.Message)
				}
				switch id {
				case "1":
					if err = enc.Encode(map[string]any{"method": "initialized", "params": map[string]any{}}); err != nil {
						return err
					}
					p := map[string]any{"cwd": s.Workdir, "sandbox": "workspace-write", "approvalPolicy": "on-request"}
					method := "thread/start"
					if s.SessionID != "" {
						method = "thread/resume"
						p["threadId"] = s.SessionID
					}
					if s.Model != "" {
						p["model"] = s.Model
					}
					if err = call(2, method, p); err != nil {
						return err
					}
				case "2":
					var res struct{ Thread struct{ ID string } }
					if json.Unmarshal(m.Result, &res) != nil || res.Thread.ID == "" || s.SessionID != "" && res.Thread.ID != s.SessionID {
						return errors.New("Codex 会话 ID 不匹配")
					}
					thread = res.Thread.ID
					emit(Event{Type: EvSession, SessionID: thread})
					p := map[string]any{"threadId": thread, "input": input(s.Prompt)}
					if s.Model != "" {
						p["model"] = s.Model
					}
					if s.Effort != "" {
						p["effort"] = s.Effort
					}
					if err = call(3, "turn/start", p); err != nil {
						return err
					}
				case "3":
					var res struct{ Turn struct{ ID string } }
					if json.Unmarshal(m.Result, &res) != nil || res.Turn.ID == "" {
						return errors.New("Codex 未返回回合 ID")
					}
					turn = res.Turn.ID
					startup.Stop()
					s.PublishInput(steer)
				}
				continue
			}
			var p struct {
				ThreadID, TurnID, Command, Reason, GrantRoot string
				Turn                                         struct {
					ID, Status string
					Error      struct{ Message string }
				}
				Item struct{ ID, Type, Text, Command string }
			}
			if e := json.Unmarshal(m.Params, &p); e != nil {
				return e
			}
			if len(m.ID) > 0 {
				switch m.Method {
				case "item/commandExecution/requestApproval", "item/fileChange/requestApproval":
					matches := thread != "" && p.ThreadID == thread && turn != "" && p.TurnID == turn
					go func() {
						allowed := false
						if s.Approve != nil && matches {
							tool, detail := "Bash", p.Command
							if m.Method == "item/fileChange/requestApproval" {
								tool, detail = "Edit", p.GrantRoot
							}
							// An opaque item ID cannot tell the approver what will run.
							if strings.TrimSpace(detail) != "" {
								allowed = s.Approve(ctx, tool, detail, p.Reason)
							}
						}
						select {
						case decisions <- decision{m.ID, allowed}:
						case <-ctx.Done():
						}
					}()
				default:
					if err = enc.Encode(map[string]any{"id": m.ID, "error": map[string]any{"code": -32601, "message": "unsupported request"}}); err != nil {
						return err
					}
				}
				continue
			}
			if p.ThreadID != thread || thread == "" {
				continue
			}
			switch m.Method {
			case "item/started":
				if p.Item.Type != "agentMessage" && p.Item.Type != "userMessage" && p.Item.Type != "reasoning" {
					emit(Event{Type: EvTool, Tool: p.Item.Type, Input: clip(p.Item.Command, 2000), CallID: p.Item.ID})
				}
			case "item/completed":
				if p.Item.Type == "agentMessage" {
					answer = p.Item.Text
					emit(Event{Type: EvText, Text: answer})
				}
			case "turn/completed":
				if turn == "" || p.Turn.ID != turn {
					continue
				}
				if p.Turn.Status != "completed" {
					return fmt.Errorf("Codex %s: %s", p.Turn.Status, p.Turn.Error.Message)
				}
				emit(Event{Type: EvResult, Text: answer, SessionID: thread})
				return nil
			}
		}
	}
}
