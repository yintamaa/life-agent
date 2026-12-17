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
	"github.com/yintamaa/life-agent/internal/node/persona"
)

// One transport per scanner's app-server. Joining/leaving is serialized,
// while requests and approvals on different threads are independent.
type codexPool struct {
	mu   sync.Mutex
	wire *codexWire
}
type codexWire struct {
	inventory persona.Inventory
	conn      *websocket.Conn
	done      chan struct{}
	writes    sync.Mutex
	mu        sync.Mutex
	threads   map[string]*codexClient
	calls     map[string]chan rpcMessage
}
type codexClient struct {
	*codexWire
	pool *codexPool
	id   string
	join *joinedSession
	cwd  string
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

func dialCodex(ctx context.Context, path string) (*codexWire, error) {
	d := websocket.Dialer{HandshakeTimeout: 4 * time.Second, NetDialContext: func(ctx context.Context, _, _ string) (net.Conn, error) {
		return (&net.Dialer{}).DialContext(ctx, "unix", path)
	}}
	conn, _, err := d.DialContext(ctx, "ws://localhost/", nil)
	if err != nil {
		return nil, errors.New("无法连接本机 Codex app-server")
	}
	conn.SetReadLimit(32 << 20)
	w := &codexWire{conn: conn, done: make(chan struct{}), threads: make(map[string]*codexClient), calls: make(map[string]chan rpcMessage)}
	go w.read()
	err = w.call(ctx, "initialize", map[string]any{"clientInfo": map[string]string{"name": "life_agent", "version": "1"}, "capabilities": map[string]bool{"experimentalApi": true}}, nil)
	if err == nil {
		err = w.write(map[string]any{"method": "initialized", "params": map[string]any{}})
	}
	if err != nil {
		conn.Close()
		return nil, err
	}
	return w, nil
}

func (p *codexPool) register(ctx context.Context, path, id, cwd string, j *joinedSession) (*codexClient, error) {
	p.mu.Lock()
	defer p.mu.Unlock()
	if p.wire != nil {
		select {
		case <-p.wire.done:
			p.wire = nil
		default:
		}
	}
	if p.wire == nil {
		w, err := dialCodex(ctx, path)
		if err != nil {
			return nil, err
		}
		p.wire = w
	}
	w := p.wire
	c := &codexClient{codexWire: w, pool: p, id: id, join: j, cwd: cwd}
	w.mu.Lock()
	if w.threads[id] != nil {
		w.mu.Unlock()
		return nil, errors.New("该线程已经连接")
	}
	w.threads[id] = c
	w.mu.Unlock()
	return c, nil
}

func (p *codexPool) join(ctx context.Context, path, id, cwd string, j *joinedSession) (*codexClient, error) {
	c, err := p.register(ctx, path, id, cwd, j)
	if err != nil {
		return nil, err
	}
	if err := c.inventory.Check(ctx, c.call, id); err != nil {
		c.release(false)
		return nil, err
	}
	call := persona.Call(c.call)
	thread, err := call.Read(ctx, id, true)
	if err != nil {
		c.release(true)
		return nil, err
	}
	if thread.Cwd != "" {
		c.cwd = thread.Cwd
	}
	if thread.Status.Type == "active" {
		// turn/started may predate this client. Events arriving during the
		// query take precedence over its snapshot.
		if turn := call.ActiveTurn(ctx, id); turn != "" {
			j.mu.Lock()
			if !j.closed && j.native.Turn == "" && j.native.ended != turn {
				j.native.Turn = turn
			}
			j.mu.Unlock()
		}
	}
	return c, nil
}

func (c *codexClient) close() { c.release(true) }

// Hold pool.mu so a later resume can never race this unsubscribe.
func (c *codexClient) release(subscribed bool) {
	c.pool.mu.Lock()
	defer c.pool.mu.Unlock()
	c.mu.Lock()
	if c.threads[c.id] != c {
		c.mu.Unlock()
		return
	}
	delete(c.threads, c.id)
	last := len(c.threads) == 0
	c.mu.Unlock()
	if last {
		if c.pool.wire == c.codexWire {
			c.pool.wire = nil
		}
		c.conn.Close()
	} else if subscribed {
		// The response needs no waiter. Frames are ordered on this connection.
		_ = c.write(map[string]any{"id": nonce(), "method": "thread/unsubscribe", "params": map[string]string{"threadId": c.id}})
	}
}

func (c *codexWire) write(m map[string]any) error {
	c.writes.Lock()
	defer c.writes.Unlock()
	c.conn.SetWriteDeadline(time.Now().Add(3 * time.Second))
	m["jsonrpc"] = "2.0"
	err := c.conn.WriteJSON(m)
	if err != nil {
		c.conn.Close()
	}
	return err
}

func (c *codexWire) call(ctx context.Context, method string, params any, dst any) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	id := nonce()
	reply := make(chan rpcMessage, 1)
	c.mu.Lock()
	c.calls[id] = reply
	c.mu.Unlock()
	defer func() { c.mu.Lock(); delete(c.calls, id); c.mu.Unlock() }()
	if err := c.write(map[string]any{"id": id, "method": method, "params": params}); err != nil {
		return errors.New("Codex 写入中断，结果未知，请核对原窗口")
	}
	select {
	case <-ctx.Done():
		return errors.New("Codex 超时，结果未知，请核对原窗口")
	case <-c.done:
		return errors.New("Codex 已断开，结果未知，请核对原窗口")
	case m := <-reply:
		if m.Error != nil {
			return fmt.Errorf("Codex %s: %s", method, m.Error.Message)
		}
		if dst != nil {
			return json.Unmarshal(m.Result, dst)
		}
		return nil
	}
}

func (c *codexWire) read() {
	defer func() {
		c.conn.Close()
		close(c.done)
		c.mu.Lock()
		defer c.mu.Unlock()
		for _, t := range c.threads {
			t.join.wake()
		}
	}()
	for {
		var m rpcMessage
		if c.conn.ReadJSON(&m) != nil {
			return
		}
		if m.Method == "" {
			var id string
			if json.Unmarshal(m.ID, &id) != nil {
				continue
			}
			c.mu.Lock()
			ch := c.calls[id]
			delete(c.calls, id)
			c.mu.Unlock()
			if ch != nil {
				ch <- m
			}
			continue
		}
		var target struct{ ThreadID string }
		if json.Unmarshal(m.Params, &target) != nil || target.ThreadID == "" {
			continue
		}
		c.mu.Lock()
		t := c.threads[target.ThreadID]
		c.mu.Unlock()
		if t == nil {
			continue
		}
		if m.Method == "serverRequest/resolved" || len(m.ID) > 0 {
			t.prompt(m)
		} else {
			t.event(m)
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

func (c *codexClient) act(ctx context.Context, r ControlRequest, o OutsideSession, route persona.Route) error {
	var input []any
	if route != persona.Interrupt {
		var err error
		input, err = c.input(ctx, r)
		if err != nil {
			return err
		}
	}
	call := persona.Call(c.call)
	thread, err := call.Read(ctx, c.id, false)
	if err != nil {
		return err
	}
	status := thread.Status.Type
	if (status != "active" && status != "idle") || (status == "idle") != (route == persona.Start) {
		return errors.New("原会话状态已变化，请刷新")
	}
	// Resolving skills and reading the thread can span a turn boundary.
	c.join.mu.Lock()
	v := &c.join.native
	stale := c.join.closed || v.Turn != "" && (v.Turn != o.turnID || route == persona.Start) ||
		status == "active" && v.ended != "" && v.ended == o.turnID ||
		route != persona.Interrupt && len(c.join.pending) > 0
	c.join.mu.Unlock()
	if stale {
		return errors.New("原轮次或审批状态已变化，请刷新")
	}
	var msgID string
	if route == persona.Queue {
		msgID = nonce()
	}
	if err := call.Submit(ctx, route, c.id, o.turnID, msgID, input); err != nil {
		return err
	}
	if route == persona.Queue {
		c.join.mu.Lock()
		c.join.native.queueRevision++
		c.join.mu.Unlock()
	}
	return nil
}
