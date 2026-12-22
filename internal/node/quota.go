package node

import (
	"context"
	"maps"
	"time"

	"github.com/yintamaa/life-agent/pkg/agent"
)

// These readings belong to one local attachment, never the durable event
// outbox. Keep at most a success and its most recent failed refresh per tool.
type localQuota struct {
	runner     agent.Runtime
	good, last agent.QuotaReading
}

func (c *Client) clearLocalQuota(name string) {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.quotaGeneration++
	if name == "" {
		clear(c.quotas)
	} else {
		delete(c.quotas, name)
	}
}

func (c *Client) readLocalQuota(ctx context.Context, name string) agent.QuotaReading {
	c.mu.Lock()
	generation := c.quotaGeneration
	c.mu.Unlock()
	rt := c.node.quotaRuntime(ctx, name)
	result := c.node.Quota(ctx, name)
	check := agent.QuotaReading{Quota: result, At: time.Now().UnixMilli()}
	c.mu.Lock()
	defer c.mu.Unlock()
	if ctx.Err() != nil || generation != c.quotaGeneration || rt == nil {
		return check
	}
	if c.quotas == nil {
		c.quotas = make(map[string]localQuota)
	}
	prev := c.quotas[name]
	next := localQuota{runner: rt, last: check}
	if result.Status == "ok" {
		next.good = check
	} else if result.KeepsPrevious() && rt == prev.runner {
		next.good = prev.good
	}
	c.quotas[name] = next
	return check
}

func (c *Client) localReadings(ctx context.Context) []agent.QuotaReading {
	c.mu.Lock()
	cached := maps.Clone(c.quotas)
	c.mu.Unlock()
	var readings []agent.QuotaReading
	for name, q := range cached {
		if c.node.quotaRuntime(ctx, name) != q.runner {
			continue
		}
		if q.good.At > 0 && q.last.KeepsPrevious() {
			readings = append(readings, q.good)
		}
		readings = append(readings, q.last)
	}
	return readings
}

// QuotaStatus uses the same enabled tools as normal sessions. A discovered
// but unapproved binary is never launched to read an account.
func (info Info) QuotaStatus(name string) string {
	for _, rt := range info.Runtimes {
		if rt.Name != name {
			continue
		}
		if rt.Error != "" {
			return "unverified"
		}
		switch rt.Quota {
		case "ready", "unsupported":
			return rt.Quota
		default:
			return "upgrade"
		}
	}
	for _, tool := range info.Tools {
		if tool.Name == name {
			switch tool.State {
			case "disabled", "missing", "detected", "wrong_cli":
				return tool.State
			}
		}
	}
	return "unavailable"
}

type quotaRead struct {
	done   chan struct{}
	result agent.Quota
}

// Recheck the active project grant before and after a read. Do not pick a
// command, account or project from a request made by a browser or remote Hub.
func (n *Node) quotaRuntime(ctx context.Context, name string) agent.Runtime {
	for _, rt := range n.Info(ctx).Runtimes {
		if rt.Name != name || rt.Error != "" || rt.Quota != "ready" {
			continue
		}
		if len(rt.Workspaces) == 0 {
			return n.runtimeFor(ctx, name, "")
		}
		for _, workspace := range rt.Workspaces {
			if runner := n.runtimeFor(ctx, name, workspace); runner != nil {
				return runner
			}
		}
	}
	return nil
}

func (n *Node) Quota(ctx context.Context, name string) agent.Quota {
	if status := n.Info(ctx).QuotaStatus(name); status != "ready" {
		return agent.Quota{Runtime: name, Status: status}
	}
	unavailable := agent.Quota{Runtime: name, Status: "unverified"}
	rt := n.quotaRuntime(ctx, name)
	if rt == nil || ctx.Err() != nil {
		return unavailable
	}
	read := &quotaRead{done: make(chan struct{})}
	if pending, loaded := n.quotaReads.LoadOrStore(rt, read); loaded {
		read = pending.(*quotaRead)
		select {
		case <-read.done:
		case <-ctx.Done():
			return agent.Quota{Runtime: name, Status: "timeout"}
		}
	} else {
		read.result = agent.ReadQuota(ctx, rt)
		n.quotaReads.Delete(rt)
		close(read.done)
	}
	if ctx.Err() == nil && n.quotaRuntime(ctx, name) != rt {
		return unavailable
	}
	return read.result
}
