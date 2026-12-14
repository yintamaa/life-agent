package node

import (
	"context"
	"time"

	"github.com/yintamaa/life-agent/internal/node/persona"
)

// Rejoin only previously attached Codex threads after a transport loss.
// The entry holds no user input, approvals, live items or credentials.
type recovery struct {
	persona.Retry
	token  string
	until  time.Time
	cancel context.CancelFunc
}

func (s *outsideScanner) connect(ctx context.Context, o OutsideSession) (*joinedSession, error) {
	j := &joinedSession{native: nativeState{queueRevision: 1}, pid: o.PID, lease: nonce(), pending: map[string]waitingPrompt{}, wake: s.notify}
	if o.Runtime == "codex" {
		c, err := s.pool.join(ctx, s.codexSocket(), o.SessionID, o.Cwd, j)
		if err != nil {
			return nil, err
		}
		j.cx, j.stop, j.done = c, c.close, c.done
	} else if err := j.listenClaude(s.claudeDir, o.SessionID); err != nil {
		return nil, err
	}
	return j, nil
}

// Called under scanner.mu. Never restore an explicitly closed thread.
func (s *outsideScanner) lost(id string, j *joinedSession) {
	if j.cx == nil {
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
		if privateSocket(s.codexSocket()) {
			return
		}
	}
	if s.retries == nil {
		s.retries = make(map[string]*recovery)
	}
	s.retries[id] = &recovery{token: nonce(), until: time.Now().Add(5 * time.Minute)}
}

// WatchOutside supplies a fresh live scan; the wire additionally requires
// thread/loaded/list before every resume. History alone is never eligible.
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
		if r == nil || r.cancel != nil || now.Before(r.Next) || o.Control == nil || o.Control.Channel != "app-server" || o.State == OutsideStopped || s.joined[o.ID] != nil {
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
			if s.retries[o.ID] != r || ctx.Err() != nil {
				if j != nil {
					j.stop()
				}
				return
			}
			if err != nil {
				r.Failed(time.Now())
				return
			}
			s.joined[o.ID] = j
			delete(s.retries, o.ID)
		})
	}
}
