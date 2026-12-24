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

	"github.com/yintamaa/life-agent/pkg/toolcmd"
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
	var approvals sync.WaitGroup
	pending := make(map[string]context.CancelFunc)
	defer approvals.Wait()
	closed := false
	closeInput := func() {
		for _, cancel := range pending {
			cancel()
		}
		mu.Lock()
		defer mu.Unlock()
		if !closed {
			closed = true
			if s.PublishInput != nil {
				s.PublishInput(nil)
			}
			in.Close()
		}
	}
	defer closeInput()
	write := func(ctx context.Context, message any) error {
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
		return json.NewEncoder(in).Encode(message)
	}
	send := func(ctx context.Context, text string) error {
		return write(ctx, map[string]any{"type": "user", "uuid": NewSessionID(), "message": map[string]string{"role": "user", "content": text}})
	}
	// The first prompt may exceed the pipe buffer. Start the reader first.
	start := make(chan error, 1)
	go func() { start <- send(ctx, s.Prompt) }()
	initialized, answered := false, false
	err = runJSONL(ctx, cmd, func(line []byte) {
		var v claudeControl
		if json.Unmarshal(line, &v) == nil {
			if v.Type == "system" && v.Subtype == "init" && !initialized && !answered && s.PublishInput != nil {
				initialized = true
				s.PublishInput(send)
			}
			if v.Type == "control_cancel_request" && pending[v.ID] != nil {
				pending[v.ID]()
			}
			if v.Type == "control_request" && !answered {
				if v.ID == "" || pending[v.ID] != nil {
					_ = cmd.Cancel()
					return
				}
				request, cancel := context.WithCancel(ctx)
				pending[v.ID] = cancel
				approvals.Go(func() {
					defer cancel()
					if err := write(request, v.response(request, s)); err != nil && request.Err() == nil {
						_ = cmd.Cancel()
					}
				})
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
	if s.Chat != nil && s.SessionID == "" && s.Chat.Escalate != "" && s.Chat.Prompt != "" {
		err := c.interactiveTurn(ctx, s, emit)
		if !errors.Is(err, errNativeRequired) || ctx.Err() != nil {
			return err
		}
		if s.Preview != nil {
			s.Preview("")
		}
	}
	s.Chat = nil
	if s.NativeWorkdir != nil {
		dir, err := s.NativeWorkdir(ctx)
		if err != nil {
			return err
		}
		if dir == "" {
			return errors.New("缺少执行工作区")
		}
		s.Workdir = dir
	}
	return c.interactiveTurn(ctx, s, emit)
}

func (c *Codex) interactiveTurn(ctx context.Context, s Spec, emit func(Event)) (err error) {
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	cmd := toolcmd.CommandContext(ctx, c.path(), "app-server")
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
	initParams := map[string]any{"clientInfo": map[string]string{"name": "life_agent", "version": "1"}}
	if s.Chat != nil {
		initParams["capabilities"] = map[string]bool{"experimentalApi": true}
	}
	if err = call(1, "initialize", initParams); err != nil {
		return err
	}
	startup := time.NewTimer(45 * time.Second)
	defer startup.Stop()
	var thread, turn, answer string
	var partial draft
	var meter codexMeter
	model := s.Model
	defer func() {
		if err != nil && meter.usage != nil {
			emit(Event{Type: EvUsage, Usage: meter.usage, Model: model})
		}
	}()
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
					if s.Chat != nil && (id == "1" || id == "2") {
						return errNativeRequired
					}
					return errors.New(m.Error.Message)
				}
				switch id {
				case "1":
					if err = enc.Encode(map[string]any{"method": "initialized", "params": map[string]any{}}); err != nil {
						return err
					}
					p := map[string]any{"cwd": s.Workdir}
					method := "thread/start"
					if s.Chat != nil {
						p = s.Chat.params()
					} else if c.Sandbox != "" {
						p["sandbox"] = c.Sandbox
						if c.Sandbox == "read-only" {
							p["approvalPolicy"] = "never"
						}
					}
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
					var res struct {
						Thread               struct{ ID string }
						Model                string
						IsolatedDynamicTools bool
					}
					// An older server may silently ignore unknown keys. Do not send the
					// lightweight request until it explicitly confirms tool isolation.
					decodeErr := json.Unmarshal(m.Result, &res)
					if s.Chat != nil && (decodeErr != nil || !res.IsolatedDynamicTools) {
						return errNativeRequired
					}
					if decodeErr != nil || res.Thread.ID == "" || s.SessionID != "" && res.Thread.ID != s.SessionID {
						return errors.New("Codex 会话 ID 不匹配")
					}
					thread = res.Thread.ID
					if res.Model != "" {
						model = res.Model
					}
					if s.Chat == nil {
						session := Event{Type: EvSession, SessionID: thread}
						if s.NativeWorkdir != nil {
							session.Workdir = s.Workdir
						}
						emit(session)
					} else {
						// Tool isolation changes the prompt, not the selected effort.
						// Omit an empty choice so Codex applies its configured default.
						s.Prompt = s.Chat.Prompt
					}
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
					if s.Chat == nil {
						s.PublishInput(steer)
					}
				}
				continue
			}
			var p struct {
				ThreadID, TurnID, Command, Reason, GrantRoot, Delta, ItemID string
				TokenUsage                                                  json.RawMessage
				Turn                                                        struct {
					ID, Status string
					Error      struct{ Message string }
				}
				Item struct {
					ID, Type, Text, Command, Server, Tool, AggregatedOutput, Status string
					Arguments                                                       json.RawMessage
					Changes                                                         []struct {
						Path string `json:"path"`
					}
					Query string
				}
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
						if s.Chat == nil && s.Approve != nil && matches {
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
			case "thread/tokenUsage/updated":
				if turn == "" || p.TurnID == turn {
					meter.observe(p.TokenUsage, turn != "")
				}
			case "item/agentMessage/delta":
				if turn != "" && p.TurnID == turn {
					partial.add(p.ItemID, p.Delta, s)
				}
			case "item/started":
				switch p.Item.Type {
				case "mcpToolCall":
					emit(Event{Type: EvTool, Tool: p.Item.Server + "." + p.Item.Tool, Input: toolArguments(p.Item.Server, p.Item.Tool, p.Item.Arguments), CallID: p.Item.ID})
				case "commandExecution":
					emit(Event{Type: EvTool, Tool: "shell", Input: clip(p.Item.Command, 2000), CallID: p.Item.ID})
				case "fileChange":
					emit(Event{Type: EvTool, Tool: "edit", Input: compactJSON(p.Item.Changes, 500), CallID: p.Item.ID})
				case "webSearch":
					emit(Event{Type: EvTool, Tool: "web_search", Input: clip(p.Item.Query, 300), CallID: p.Item.ID})
				case "agentMessage", "userMessage", "reasoning":
				default:
					emit(Event{Type: EvTool, Tool: p.Item.Type, Input: clip(p.Item.Command, 2000), CallID: p.Item.ID})
				}
			case "item/completed":
				if p.Item.Type == "commandExecution" {
					emit(Event{Type: EvToolResult, Tool: "shell", Text: clip(p.Item.AggregatedOutput, 2000), CallID: p.Item.ID, IsError: p.Item.Status == "failed"})
				}
				if p.Item.Type == "agentMessage" {
					answer = p.Item.Text
					if s.Chat == nil {
						emit(Event{Type: EvText, Text: answer})
					}
				}
			case "turn/completed":
				if turn == "" || p.Turn.ID != turn {
					continue
				}
				if p.Turn.Status != "completed" {
					return fmt.Errorf("Codex %s: %s", p.Turn.Status, p.Turn.Error.Message)
				}
				result := Event{Type: EvResult, Text: answer, Model: model, Usage: meter.usage, InputTokens: meter.firstInput}
				if s.Chat != nil {
					if strings.TrimSpace(answer) == "" || strings.TrimSpace(answer) == s.Chat.Escalate {
						return errNativeRequired
					}
					result.Chat = true
				} else {
					result.SessionID = thread
				}
				emit(result)
				return nil
			}
		}
	}
}
