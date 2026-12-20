// Package persona adapts the native session logic from nwverse/persona
// (adb7866e8a, server/internal/node/codex_remote.go). See LICENSE.
// The host owns transport, user identity, approvals and thread selection.
package persona

import (
	"context"
	"errors"
	"sync"
	"time"
)

type Call func(context.Context, string, any, any) error

type flight struct {
	done chan struct{}
	set  map[string]bool
	err  error
}

// One inventory per live app-server connection. Only concurrent requests
// share a query. Never resume a thread based on a previous scan's cache.
type Inventory struct {
	mu     sync.Mutex
	active *flight
}

func (c *Inventory) Check(ctx context.Context, call Call, thread string) error {
	c.mu.Lock()
	f := c.active
	if f == nil {
		f = &flight{done: make(chan struct{})}
		c.active = f
		go func() {
			// Closing the wire also ends the RPC. Cancellation of a single waiter
			// must not break a second join sharing this flight.
			lctx, cancel := context.WithTimeout(context.Background(), 8*time.Second)
			defer cancel()
			f.set, f.err = loaded(lctx, call)
			c.mu.Lock()
			c.active = nil
			close(f.done)
			c.mu.Unlock()
		}()
	}
	c.mu.Unlock()
	select {
	case <-ctx.Done():
		return ctx.Err()
	case <-f.done:
		if f.err != nil {
			return f.err
		}
		if !f.set[thread] {
			return errors.New("该线程不在共享 Codex 服务中，请回原窗口操作")
		}
		return nil
	}
}

func loaded(ctx context.Context, call Call) (map[string]bool, error) {
	ids := map[string]bool{}
	cursor := ""
	seen := map[string]bool{}
	for {
		var page struct {
			Data       []string
			NextCursor string
		}
		p := map[string]any{"limit": 100}
		if cursor != "" {
			p["cursor"] = cursor
		}
		if err := call(ctx, "thread/loaded/list", p, &page); err != nil {
			return nil, err
		}
		for _, id := range page.Data {
			ids[id] = true
		}
		cursor = page.NextCursor
		if cursor == "" {
			return ids, nil
		}
		if seen[cursor] {
			return nil, errors.New("app-server 返回重复的分页游标")
		}
		seen[cursor] = true
	}
}

type Thread struct {
	ID, Cwd, Model, ReasoningEffort string
	Status                          struct{ Type string }
}

func (call Call) Read(ctx context.Context, id string, resume bool) (Thread, error) {
	var reply struct{ Thread Thread }
	method := "thread/read"
	params := map[string]any{"threadId": id}
	if resume {
		method = "thread/resume"
		params["excludeTurns"] = true
	} else {
		params["includeTurns"] = false
	}
	if err := call(ctx, method, params, &reply); err != nil {
		return Thread{}, err
	}
	if reply.Thread.ID != id {
		return Thread{}, errors.New("Codex 返回的线程不匹配")
	}
	return reply.Thread, nil
}

// Persona's activeTurn, limited to the newest turn without its items.
// Never substitute a newly discovered ID for the user's expected turn.
func (call Call) ActiveTurn(ctx context.Context, id string) string {
	var reply struct{ Data []struct{ ID, Status string } }
	if call(ctx, "thread/turns/list", map[string]any{"threadId": id, "sortDirection": "desc", "limit": 1, "itemsView": "notLoaded"}, &reply) != nil {
		return ""
	}
	if len(reply.Data) == 1 && reply.Data[0].Status == "inProgress" {
		return reply.Data[0].ID
	}
	return ""
}

type Route string

const (
	Start     Route = "turn/start"
	Steer     Route = "turn/steer"
	Queue     Route = "thread/queue/add"
	Interrupt Route = "turn/interrupt"
	Peer      Route = "claude/peer"
	Owner     Route = "claude/owner"
	Abort     Route = "claude/abort"
)

// Resolve keeps owner submissions, peer messages and explicit queue requests
// distinct. A failed route must not be retried through another route.
func Resolve(channel, action string, active bool) (Route, error) {
	switch channel {
	case "app-server":
		switch action {
		case "queue":
			if active {
				return Queue, nil
			}
		case "interrupt":
			if active {
				return Interrupt, nil
			}
		case "send":
			if active {
				return Steer, nil
			}
			return Start, nil
		}
	case "peer":
		switch action {
		case "owner":
			return Owner, nil
		case "abort":
			if active {
				return Abort, nil
			}
		case "send", "interrupt":
			return Peer, nil
		}
	}
	return "", errors.New("该会话当前不支持这项操作")
}

// Submit sends exactly one operation, with no runtime configuration overrides.
func (call Call) Submit(ctx context.Context, route Route, id, turn, msgID string, input []any) error {
	params := map[string]any{"threadId": id}
	if route != Interrupt {
		params["input"] = input
	}
	if route != Start && turn == "" {
		return errors.New("当前轮次尚未同步，请刷新")
	}
	switch route {
	case Queue:
		if msgID == "" {
			return errors.New("缺少队列消息编号")
		}
		params["clientUserMessageId"] = msgID
	case Interrupt:
		params["turnId"] = turn
	case Steer:
		params["expectedTurnId"] = turn
	case Start:
	default:
		return errors.New("无效的 Codex 操作")
	}
	var ack struct {
		Turn             struct{ ID string }
		TurnID           string
		QueuedSubmission struct{ ID, ClientUserMessageID string }
	}
	if err := call(ctx, string(route), params, &ack); err != nil {
		return err
	}
	switch route {
	case Queue:
		if ack.QueuedSubmission.ID == "" || ack.QueuedSubmission.ClientUserMessageID != msgID {
			return errors.New("队列回执不匹配，请核对原窗口，勿重复发送")
		}
	case Steer:
		if ack.TurnID != turn {
			return errors.New("追加回执不匹配，请核对原窗口")
		}
	case Start:
		if ack.Turn.ID == "" {
			return errors.New("未收到轮次编号，请核对原窗口")
		}
	}
	return nil
}
