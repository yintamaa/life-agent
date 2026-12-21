package node

import (
	"context"
	"errors"
	"time"

	"github.com/yintamaa/life-agent/internal/node/agyterminal"
	"github.com/yintamaa/life-agent/internal/node/persona"
)

// Rejoin only previously attached sessions after transport loss.
// The entry holds no user input, approvals, live items or credentials.
type recovery struct {
	persona.Retry
	channel, peer, cwd string
	interrupted        bool
	pid                int
	started            time.Time
	token              string
	until              time.Time
	cancel             context.CancelFunc
}

func (s *outsideScanner) connect(ctx context.Context, o OutsideSession) (*joinedSession, error) {
	if o.Control == nil {
		return nil, errors.New("未发现原会话通道")
	}
	channel := o.Control.Channel
	if channel == agyChannel && s.startACP != nil {
		return s.startACP(ctx, o)
	}
	j := &joinedSession{channel: channel, peer: o.peer, started: o.StartedAt, native: nativeState{queueRevision: 1}, pid: o.processID(), lease: nonce(), pending: map[string]waitingPrompt{}, wake: s.notify}
	switch channel {
	case "app-server":
		c, err := s.pool.join(ctx, s.codexSocket(), o.SessionID, o.Cwd, j)
		if err != nil {
			return nil, err
		}
		j.cx, j.stop, j.done = c, c.close, c.done
	case "peer":
		if !privateSocket(o.peer) {
			return nil, errors.New("Claude 原会话不在线")
		}
		if err := j.listenClaude(s.claudeDir, o.SessionID); err != nil {
			return nil, err
		}
	case agyterminal.Channel:
		if err := agyterminal.Act(ctx, o.peer, o.SessionID, "probe", ""); err != nil {
			return nil, err
		}
		j.stop = func() {}
	default:
		return nil, errors.New("未知原会话通道")
	}
	return j, nil
}

// Called under scanner.mu. Never restore an explicitly closed thread.
func (s *outsideScanner) lost(id string, j *joinedSession) {
	if !controlFor(j.channel).supports("reconnect") {
		return
	}
	j.mu.Lock()
	defer j.mu.Unlock()
	if j.closed {
		return
	}
	select {
	case <-j.done:
	default:
		if j.cx != nil && privateSocket(s.codexSocket()) {
			return
		}
	}
	if s.retries == nil {
		s.retries = make(map[string]*recovery)
	}
	s.retries[id] = &recovery{
		channel: j.channel, peer: j.peer, pid: j.pid, started: j.started, cwd: j.agyCwd,
		interrupted: j.agy != nil && j.native.Turn != "",
		token:       nonce(), until: time.Now().Add(5 * time.Minute),
	}
}

// Never convert an online connection to a different channel. Only a previous
// ACP lease may recover from a stopped row in the original workspace.
func (r *recovery) matches(o OutsideSession) bool {
	if o.Control == nil || o.Control.Channel != r.channel {
		return false
	}
	switch r.channel {
	case agyChannel:
		return o.Cwd == r.cwd && o.State == OutsideStopped
	case "peer":
		return o.State != OutsideStopped && o.PID == r.pid && o.peer == r.peer && o.StartedAt.Equal(r.started)
	case "app-server":
		return o.State != OutsideStopped
	}
	return false
}

func (s *outsideScanner) rejoin(ctx context.Context, list []OutsideSession) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if len(s.retries) == 0 {
		return
	}
	now := time.Now()
	for id, r := range s.retries {
		if now.After(r.until) && r.cancel == nil {
			delete(s.retries, id)
		}
	}
	for _, o := range list {
		if s.rejoining >= persona.JoinConcurrency || ctx.Err() != nil {
			return
		}
		r := s.retries[o.ID]
		if r == nil || r.cancel != nil || now.Before(r.Next) || !r.matches(o) || s.joined[o.ID] != nil {
			continue
		}
		if _, busy := s.inflight.LoadOrStore(o.ID, true); busy {
			continue
		}
		attempt, cancel := context.WithTimeout(ctx, 15*time.Second)
		r.cancel = cancel
		s.rejoining++
		s.recoveryWG.Go(func() {
			defer cancel()
			j, err := s.connect(attempt, o)
			s.mu.Lock()
			defer s.mu.Unlock()
			defer s.notify()
			s.rejoining--
			s.inflight.Delete(o.ID)
			r.cancel = nil
			if s.retries[o.ID] != r || ctx.Err() != nil || time.Now().After(r.until) {
				if j != nil {
					j.stop()
				}
				return
			}
			if err != nil || attempt.Err() != nil {
				if j != nil {
					j.stop()
				}
				r.Failed(time.Now())
				return
			}
			if r.interrupted {
				j.mu.Lock()
				j.native.Failure = "已重新连接。上一轮的完成状态未知，请核对历史，消息和审批均未重发。"
				j.mu.Unlock()
			}
			s.joined[o.ID] = j
			delete(s.retries, o.ID)
		})
	}
}
