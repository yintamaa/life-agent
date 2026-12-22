package work

import (
	"context"
	"encoding/json"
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

func (m *Manager) Quota(ctx context.Context, name, runtime string) agent.Quota {
	q := agent.Quota{Runtime: runtime, Status: "offline"}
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
	var answer agent.Quota
	switch l := link.(type) {
	case LocalLink:
		answer = l.N.Quota(ctx, runtime)
	case *remoteLink:
		raw, err := l.callResult(ctx, "usage_quota", runtime)
		if err == nil && len(raw) <= 32<<10 {
			if json.Unmarshal(raw, &answer) != nil {
				answer = agent.Quota{}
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
