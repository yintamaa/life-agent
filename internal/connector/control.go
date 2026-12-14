package connector

import (
	"context"
	"errors"
	"sync"
	"sync/atomic"

	"github.com/yintamaa/life-agent/internal/model"
)

// Control serializes connector lifetimes. A restart always joins the old
// instance before starting another writer to the same source.
type Control struct {
	Source  Connector
	Status  *Status
	sink    Sink
	ctx     context.Context
	mu      sync.Mutex
	cancel  context.CancelFunc
	done    chan struct{}
	running atomic.Bool
}

func Manage(ctx context.Context, c Connector, st *Status, sink Sink, enabled bool) (*Control, error) {
	m := &Control{Source: c, Status: st, sink: sink, ctx: ctx}
	mode, err := sink.Cursor(ctx, c.ID(), "control.enabled")
	if err != nil {
		return nil, err
	}
	if mode == "on" || (mode == "" && enabled) {
		m.start()
	} else {
		st.Disabled("渠道已停用，不再接收新消息")
	}
	return m, nil
}

func (m *Control) Running() bool { return m.running.Load() }

func (m *Control) start() {
	ctx, cancel := context.WithCancel(m.ctx)
	m.cancel = cancel
	m.done = make(chan struct{})
	m.Status.Connecting()
	m.running.Store(true)
	go func() {
		defer close(m.done)
		defer m.running.Store(false)
		if err := m.Source.Run(ctx, m.sink, m.Status); err != nil && ctx.Err() == nil {
			m.Status.Fail(err)
		}
	}()
}
func (m *Control) stop() {
	if m.cancel != nil {
		m.running.Store(false)
		m.cancel()
		<-m.done
		m.cancel = nil
	}
}
func (m *Control) Close() {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.stop()
}
func (m *Control) Change(ctx context.Context, action string) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	if err := m.ctx.Err(); err != nil {
		return err
	}
	switch action {
	case "start", "pause":
		mode := "on"
		if action == "pause" {
			mode = "off"
		}
		if err := m.sink.SetCursor(ctx, m.Source.ID(), "control.enabled", mode); err != nil {
			return err
		}
		if action == "start" && m.Running() {
			return nil
		}
	case "refresh":
		if !m.Running() || m.Status.Snapshot().State == model.StateDisabled {
			return errors.New("请先启用来源并检查依赖")
		}
	default:
		return errors.New("不支持的连接操作")
	}
	m.stop()
	if action == "pause" {
		m.Status.Disabled("渠道已停用，不再接收新消息")
	} else {
		m.start()
	}
	return nil
}
