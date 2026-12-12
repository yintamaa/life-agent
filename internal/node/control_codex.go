package node

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"sync"
	"time"

	"github.com/gorilla/websocket"
)

// One connection per explicitly attached thread. No thread/start, shell
// input, configuration overrides or automatic replay after a disconnect.
type codexClient struct {
	conn      *websocket.Conn
	id        string
	join      *joinedSession
	done      chan struct{}
	writes    sync.Mutex
	responses chan rpcMessage
}
type rpcMessage struct {
	ID     json.RawMessage `json:"id"`
	Method string          `json:"method"`
	Params json.RawMessage `json:"params"`
	Result json.RawMessage `json:"result"`
	Error  *struct {
		Message string `json:"message"`
	} `json:"error"`
}

func dialCodex(ctx context.Context, path, id string, j *joinedSession) (*codexClient, error) {
	d := websocket.Dialer{HandshakeTimeout: 4 * time.Second, NetDialContext: func(ctx context.Context, _, _ string) (net.Conn, error) {
		return (&net.Dialer{}).DialContext(ctx, "unix", path)
	}}
	conn, _, err := d.DialContext(ctx, "ws://localhost/", nil)
	if err != nil {
		return nil, errors.New("无法连接本机 Codex app-server")
	}
	conn.SetReadLimit(32 << 20)
	c := &codexClient{conn: conn, id: id, join: j, done: make(chan struct{}), responses: make(chan rpcMessage, 2)}
	go c.read()
	err = c.call(ctx, "initialize", map[string]any{"clientInfo": map[string]string{"name": "life_agent", "version": "1"}, "capabilities": map[string]bool{"experimentalApi": true}}, nil)
	if err == nil {
		err = c.write(map[string]any{"method": "initialized", "params": map[string]any{}})
	}
	if err != nil {
		c.close()
		return nil, err
	}
	return c, nil
}

func (c *codexClient) loaded(ctx context.Context) error {
	cursor := ""
	for {
		params := map[string]any{"limit": 100}
		if cursor != "" {
			params["cursor"] = cursor
		}
		var page struct {
			Data       []string
			NextCursor string
		}
		if err := c.call(ctx, "thread/loaded/list", params, &page); err != nil {
			return err
		}
		for _, id := range page.Data {
			if id == c.id {
				return nil
			}
		}
		if page.NextCursor == "" || cursor == page.NextCursor {
			return errors.New("该线程不在共享 Codex 服务中，请回原窗口操作")
		}
		cursor = page.NextCursor
	}
}

func joinCodex(ctx context.Context, path, id string, j *joinedSession) (*codexClient, error) {
	c, err := dialCodex(ctx, path, id, j)
	if err != nil {
		return nil, err
	}
	var result struct{ Thread struct{ ID string } }
	if err = c.loaded(ctx); err == nil {
		err = c.call(ctx, "thread/resume", map[string]any{"threadId": id, "excludeTurns": true}, &result)
		if err == nil && result.Thread.ID != id {
			err = errors.New("Codex 返回的线程不匹配")
		}
	}
	if err != nil {
		c.close()
		return nil, err
	}
	return c, nil
}
func (c *codexClient) close() { c.conn.Close() }
func (c *codexClient) write(m map[string]any) error {
	c.writes.Lock()
	defer c.writes.Unlock()
	c.conn.SetWriteDeadline(time.Now().Add(3 * time.Second))
	m["jsonrpc"] = "2.0"
	return c.conn.WriteJSON(m)
}

// Only the serialized control path issues calls. Server requests are
// multiplexed by the reader independently of client responses.
func (c *codexClient) call(ctx context.Context, method string, params any, dst any) error {
	id := nonce()
	if err := c.write(map[string]any{"id": id, "method": method, "params": params}); err != nil {
		return err
	}
	for {
		select {
		case <-ctx.Done():
			c.close()
			return errors.New("Codex 超时，结果未知，请核对原窗口")
		case <-c.done:
			return errors.New("Codex 已断开，请核对原窗口")
		case msg := <-c.responses:
			if string(msg.ID) != `"`+id+`"` {
				continue
			}
			if msg.Error != nil {
				return fmt.Errorf("Codex %s: %s", method, msg.Error.Message)
			}
			if dst != nil {
				return json.Unmarshal(msg.Result, dst)
			}
			return nil
		}
	}
}
func (c *codexClient) read() {
	defer func() { c.close(); close(c.done); c.join.wake() }()
	for {
		var m rpcMessage
		if c.conn.ReadJSON(&m) != nil {
			return
		}
		if m.Method == "" {
			select {
			case c.responses <- m:
			default:
				return
			}
		} else if m.Method == "serverRequest/resolved" || len(m.ID) > 0 {
			c.prompt(m)
		}
	}
}
func (c *codexClient) prompt(m rpcMessage) {
	var p struct {
		ThreadID  string
		RequestID json.RawMessage
		Questions []struct {
			ID, Question string
			Options      []struct{ Label string }
			IsSecret     bool
		}
		AvailableDecisions []any
	}
	if json.Unmarshal(m.Params, &p) != nil || p.ThreadID != c.id {
		return
	}
	j := c.join
	j.mu.Lock()
	defer j.mu.Unlock()
	defer j.wake()
	if m.Method == "serverRequest/resolved" {
		delete(j.pending, string(p.RequestID))
		return
	}
	if len(m.Params) > 64<<10 {
		return
	}
	a := OutsidePrompt{ID: nonce(), Detail: string(m.Params)}
	switch m.Method {
	case "item/commandExecution/requestApproval":
		a.Title = "执行命令"
		if len(p.AvailableDecisions) > 0 {
			accept, decline := false, false
			for _, v := range p.AvailableDecisions {
				accept = accept || v == "accept"
				decline = decline || v == "decline"
			}
			if !accept || !decline {
				return
			}
		}
	case "item/fileChange/requestApproval":
		a.Title = "修改文件"
	case "item/tool/requestUserInput":
		a.Title = "需要你回答"
		for _, q := range p.Questions {
			if q.ID == "" || q.IsSecret {
				return
			}
			question := OutsideQuestion{ID: q.ID, Question: q.Question}
			for _, v := range q.Options {
				question.Options = append(question.Options, v.Label)
			}
			a.Questions = append(a.Questions, question)
		}
		if len(a.Questions) == 0 {
			return
		}
	default:
		return
	}
	j.pending[string(m.ID)] = waitingPrompt{a, func(r ControlRequest) error {
		result := map[string]any{"decision": "decline"}
		if r.Action == "allow" {
			result["decision"] = "accept"
		}
		if r.Action == "answer" {
			answers := map[string]any{}
			for _, q := range a.Questions {
				answers[q.ID] = map[string]any{"answers": []string{r.Answers[q.ID]}}
			}
			result = map[string]any{"answers": answers}
		}
		return c.write(map[string]any{"id": m.ID, "result": result})
	}}
}

func (c *codexClient) act(ctx context.Context, r ControlRequest, o OutsideSession) error {
	var reply struct {
		Thread struct {
			ID     string
			Status struct{ Type string }
		}
	}
	if err := c.call(ctx, "thread/read", map[string]any{"threadId": c.id, "includeTurns": false}, &reply); err != nil {
		return err
	}
	status := reply.Thread.Status.Type
	if reply.Thread.ID != c.id || (status != "active" && status != "idle") {
		return errors.New("Codex 线程不可操作")
	}
	params := map[string]any{"threadId": c.id}
	if status == "active" {
		if o.turnID == "" || o.State == OutsideIdle || r.Action == "dispatch" {
			return errors.New("当前轮次尚未同步，请刷新")
		}
		if r.Action == "interrupt" {
			params["turnId"] = o.turnID
			return c.call(ctx, "turn/interrupt", params, nil)
		}
		params["expectedTurnId"] = o.turnID
	} else if o.State != OutsideIdle || r.Action == "interrupt" {
		return errors.New("原轮次已结束，请刷新")
	}
	params["input"] = []any{map[string]any{"type": "text", "text": r.Text, "text_elements": []any{}}}
	if status == "active" {
		return c.call(ctx, "turn/steer", params, nil)
	}
	return c.call(ctx, "turn/start", params, nil)
}
