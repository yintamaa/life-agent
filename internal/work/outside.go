package work

import (
	"context"
	"encoding/json"
	"errors"
	"sort"
	"time"

	"github.com/yintamaa/life-agent/internal/node"
)

// outsideSnap is the latest list of outside sessions one node reported.
type outsideSnap struct {
	link NodeLink
	list []node.OutsideSession
}

// OutsideSession is an outside session as the UI lists it.
type OutsideSession struct {
	node.OutsideSession
	Node string `json:"node"`
	// Activity: what it is doing, from its latest step (same wording as tasks).
	Activity string `json:"activity,omitempty"`
}

// OutsideSessions implements the node's outsideReporter for the in-process node.
func (m *Manager) OutsideSessions(_ context.Context, nodeName string, list []node.OutsideSession) error {
	m.mu.RLock()
	l := m.nodes[nodeName]
	m.mu.RUnlock()
	m.SetOutside(nodeName, l, list)
	return nil
}

// SetOutside replaces what node reported about its outside sessions. from is
// the link that sent it: a report from a link that was replaced is dropped.
func (m *Manager) SetOutside(nodeName string, from NodeLink, list []node.OutsideSession) {
	m.mu.Lock()
	if cur, ok := m.nodes[nodeName]; ok && from != nil && cur != from {
		m.mu.Unlock()
		return
	}
	old, had := m.outside[nodeName]
	m.outside[nodeName] = outsideSnap{link: from, list: list}
	m.mu.Unlock()
	if had && sameOutside(old.list, list) {
		return
	}
	if m.OnOutside != nil {
		m.OnOutside()
	}
}

func sameOutside(a, b []node.OutsideSession) bool {
	x, _ := json.Marshal(a)
	y, _ := json.Marshal(b)
	return string(x) == string(y)
}

// Outside lists the live outside sessions of every online node: needs you, working, then the rest by recency.
func (m *Manager) Outside() []OutsideSession {
	m.mu.RLock()
	var out []OutsideSession
	for name, s := range m.outside {
		if _, online := m.nodes[name]; !online {
			continue
		}
		for _, o := range s.list {
			item := OutsideSession{OutsideSession: o, Node: name}
			if o.State != node.OutsideIdle && o.Tool != "" {
				item.Activity = Activity(o.Tool, o.ToolInput)
			}
			out = append(out, item)
		}
	}
	m.mu.RUnlock()
	rank := map[string]int{node.OutsideNeeds: 0, node.OutsideWorking: 1, node.OutsideIdle: 2}
	sort.SliceStable(out, func(i, j int) bool {
		if rank[out[i].State] != rank[out[j].State] {
			return rank[out[i].State] < rank[out[j].State]
		}
		if !out[i].UpdatedAt.Equal(out[j].UpdatedAt) {
			return out[i].UpdatedAt.After(out[j].UpdatedAt)
		}
		return out[i].ID < out[j].ID
	})
	return out
}

// ErrOutsideGone: the session is not (or no longer) listed.
var ErrOutsideGone = errors.New("会话已结束或节点不在线")

// OutsideEvents reads a listed outside session's transcript after seq.
func (m *Manager) OutsideEvents(ctx context.Context, nodeName, id string, after int64) ([]node.OutsideEvent, error) {
	m.mu.RLock()
	l, online := m.nodes[nodeName]
	listed := false
	for _, o := range m.outside[nodeName].list {
		if o.ID == id {
			listed = true
			break
		}
	}
	m.mu.RUnlock()
	if !online || !listed {
		return nil, ErrOutsideGone
	}
	ctx, cancel := context.WithTimeout(ctx, 20*time.Second)
	defer cancel()
	return l.OutsideEvents(ctx, id, after)
}
