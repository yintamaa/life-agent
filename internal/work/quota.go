package work

import (
	"context"
	"encoding/json"
	"sync"
	"time"

	"github.com/yintamaa/life-agent/pkg/agent"
	"github.com/yintamaa/life-agent/pkg/firststart"
)

type QuotaTarget struct {
	Node    string `json:"node"`
	Runtime string `json:"runtime,omitempty"`
	Status  string `json:"status"`
}

// QuotaTargets performs no account queries. Read enabled tools independently
// so an offline node or slow CLI doesn't hold up the other results.
func (m *Manager) QuotaTargets(ctx context.Context) []QuotaTarget {
	out := []QuotaTarget{}
	for _, n := range m.Nodes(ctx) {
		if !n.Online || n.Info == nil {
			out = append(out, QuotaTarget{Node: n.Name, Status: "offline"})
			continue
		}
		start := len(out)
		for _, tool := range firststart.Tools() {
			if status := n.Info.QuotaStatus(tool.Runtime); status != "unavailable" {
				out = append(out, QuotaTarget{Node: n.Name, Runtime: tool.Runtime, Status: status})
			}
		}
		if len(out) == start {
			out = append(out, QuotaTarget{Node: n.Name, Status: "unavailable"})
		}
	}
	return out
}

func (m *Manager) Quota(ctx context.Context, name, runtime string) (result agent.Quota) {
	q := agent.Quota{Runtime: runtime, Status: "offline"}
	var at int64
	link, err := m.link(name)
	if err != nil {
		return q
	}
	ctx, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()
	q.Status = link.Info(ctx).QuotaStatus(runtime)
	if q.Status != "ready" {
		return q
	}
	defer func() {
		if ctx.Err() == context.Canceled {
			return
		}
		m.mu.Lock()
		defer m.mu.Unlock()
		if m.nodes[name] != link {
			return
		}
		if at <= 0 || at > time.Now().UnixMilli() {
			at = time.Now().UnixMilli()
		}
		m.saveQuotaLocked(name, result, at)
	}()
	var answer agent.Quota
	switch l := link.(type) {
	case LocalLink:
		answer = l.N.Quota(ctx, runtime)
	case *remoteLink:
		raw, err := l.callResult(ctx, "usage_quota", runtime)
		if err == nil && len(raw) <= 32<<10 {
			var reading agent.QuotaReading
			if json.Unmarshal(raw, &reading) == nil {
				answer = reading.Quota
				if l.local && answer.Runtime == runtime {
					at = reading.At
				}
			}
		}
	}
	if current, _ := m.link(name); current != link {
		q.Status = "offline"
		return q
	}
	if ctx.Err() != nil {
		q.Status = "timeout"
		return q
	}
	if answer.Runtime != runtime {
		q.Status = "failed"
		return q
	}
	return answer.Checked(time.Now())
}

func (m *Manager) saveQuotaLocked(name string, result agent.Quota, at int64) {
	if m.quotas == nil {
		m.quotas = make(map[QuotaTarget]quotaSnapshot)
	}
	key := QuotaTarget{name, result.Runtime, "ready"}
	old := m.quotas[key]
	snap := quotaSnapshot{QuotaTarget: key, checked: time.UnixMilli(at)}
	if old.checked.After(snap.checked) {
		return
	}
	snap.Status = result.Status
	if result.Status == "ok" {
		snap.Result, snap.At = &result, at
	} else if result.KeepsPrevious() {
		snap.Result, snap.At = old.Result, old.At
	}
	m.quotas[key] = snap
}

// Keep only sanitized values for the current node connection in memory.
// A disconnected node can show its last reading until it registers again.
type quotaSnapshot struct {
	QuotaTarget
	Result  *agent.Quota `json:"result,omitempty"`
	At      int64        `json:"at,omitempty"`
	checked time.Time
}

func (m *Manager) QuotaSnapshots(ctx context.Context) []quotaSnapshot {
	targets := m.QuotaTargets(ctx)
	m.mu.RLock()
	defer m.mu.RUnlock()
	rows := []quotaSnapshot{}
	for _, t := range targets {
		if t.Status == "offline" {
			start := len(rows)
			for _, tool := range firststart.Tools() {
				s := m.quotas[QuotaTarget{t.Node, tool.Runtime, "ready"}]
				if s.Result != nil {
					s.Status = "offline"
					rows = append(rows, s)
				}
			}
			if len(rows) > start {
				continue
			}
		}
		if s, ok := m.quotas[t]; ok {
			rows = append(rows, s)
		} else {
			rows = append(rows, quotaSnapshot{QuotaTarget: t})
		}
	}
	return rows
}

func (m *Manager) RunQuotaUpdates(ctx context.Context) {
	ticker := time.NewTicker(30 * time.Second)
	defer ticker.Stop()
	for {
		m.updateQuotas(ctx)
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
		}
	}
}

func (m *Manager) updateQuotas(ctx context.Context) {
	var wg sync.WaitGroup
	for _, t := range m.QuotaTargets(ctx) {
		m.mu.Lock()
		key := QuotaTarget{t.Node, t.Runtime, "ready"}
		if t.Status != "ready" {
			delete(m.quotas, key)
			m.mu.Unlock()
			continue
		}
		last := m.quotas[key]
		m.mu.Unlock()
		if time.Since(last.checked) < 5*time.Minute {
			continue
		}
		wg.Add(1)
		go func() { defer wg.Done(); m.Quota(ctx, t.Node, t.Runtime) }()
	}
	wg.Wait()
}

func (m *Manager) clearQuotaLocked(name string) {
	for k := range m.quotas {
		if k.Node == name {
			delete(m.quotas, k)
		}
	}
}
