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

// One transport per scanner's app-server. Joining/leaving is serialized,
// while requests and approvals on different threads are independent.
type codexPool struct {
	mu   sync.Mutex
	wire *codexWire
}
type codexWire struct {
	conn    *websocket.Conn
	done    chan struct{}
	writes  sync.Mutex
	mu      sync.Mutex
	threads map[string]*codexClient
	calls   map[string]chan rpcMessage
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
	if err := c.loaded(ctx); err != nil {
		c.release(false)
		return nil, err
	}
	var reply struct{ Thread struct{ ID, Cwd string } }
	err = c.call(ctx, "thread/resume", map[string]any{"threadId": id, "excludeTurns": true}, &reply)
	if err == nil && reply.Thread.ID != id {
		err = errors.New("Codex 返回的线程不匹配")
	}
	if err != nil {
		c.release(true)
		return nil, err
	}
	if reply.Thread.Cwd != "" {
		c.cwd = reply.Thread.Cwd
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

func (c *codexClient) act(ctx context.Context, r ControlRequest, o OutsideSession) error {
	var input []any
	if r.Action != "interrupt" {
		var err error
		input, err = c.input(ctx, r)
		if err != nil {
			return err
		}
	}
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
	// Resolving skills and reading the thread can span a turn boundary.
	c.join.mu.Lock()
	v := &c.join.native
	stale := c.join.closed || v.Turn != "" && (v.Turn != o.turnID || o.State == OutsideIdle) ||
		status == "active" && v.ended != "" && v.ended == o.turnID ||
		r.Action != "interrupt" && len(c.join.pending) > 0
	c.join.mu.Unlock()
	if stale {
		return errors.New("原轮次或审批状态已变化，请刷新")
	}
	params := map[string]any{"threadId": c.id}
	if status == "active" {
		if o.turnID == "" || o.State == OutsideIdle {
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
	params["input"] = input
	if r.Action == "queue" {
		if status != "active" {
			return errors.New("原轮次已结束，请确认后再发送")
		}
		msgID := nonce()
		var ack struct {
			QueuedSubmission struct{ ID, ClientUserMessageID string }
		}
		err := c.call(ctx, "thread/queue/add", map[string]any{"threadId": c.id, "clientUserMessageId": msgID, "input": input}, &ack)
		if err != nil {
			return err
		}
		if ack.QueuedSubmission.ID == "" || ack.QueuedSubmission.ClientUserMessageID != msgID {
			return errors.New("队列回执不匹配，请核对原窗口，勿重复发送")
		}
		c.join.mu.Lock()
		c.join.native.queueRevision++
		c.join.mu.Unlock()
		return nil
	}
	if status == "active" {
		var ack struct{ TurnID string }
		if err := c.call(ctx, "turn/steer", params, &ack); err != nil {
			return err
		}
		if ack.TurnID != o.turnID {
			return errors.New("追加回执不匹配，请核对原窗口")
		}
		return nil
	}
	var ack struct{ Turn struct{ ID string } }
	if err := c.call(ctx, "turn/start", params, &ack); err != nil {
		return err
	}
	if ack.Turn.ID == "" {
		return errors.New("未收到轮次编号，请核对原窗口")
	}
	return nil
}
