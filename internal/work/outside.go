package work

import (
	"context"
	"encoding/json"
	"errors"
	"net/url"
	"sort"
	"strings"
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
	l, local := m.nodes[nodeName].(LocalLink) // only the in-process node reports this way
	m.mu.RUnlock()
	if local {
		m.SetOutside(nodeName, l, list)
	}
	return nil
}

// SetOutside replaces what node reported about its outside sessions. from is
// the link that sent it: a report from a link that is not (or no longer) the
// node's current one is dropped, and only that link's report is ever listed.
func (m *Manager) SetOutside(nodeName string, from NodeLink, list []node.OutsideSession) {
	list = validOutside(list)
	m.mu.Lock()
	if cur, ok := m.nodes[nodeName]; !ok || from == nil || cur != from {
		m.mu.Unlock()
		return
	}
	old, had := m.outside[nodeName]
	m.outside[nodeName] = outsideSnap{link: from, list: list}
	m.mu.Unlock()
	if had && sameOutside(old.list, list) {
		return
	}
	if m.OnNotice != nil {
		seen := map[string]bool{}
		for _, o := range old.list {
			if o.Control != nil {
				for _, p := range o.Control.Pending {
					seen[p.ID] = true
				}
			}
		}
		for _, o := range list {
			if o.Control == nil {
				continue
			}
			for _, p := range o.Control.Pending {
				if !seen[p.ID] {
					m.notice(Notice{Kind: "outside", Title: o.Runtime + " 等你确认", Body: "打开原会话查看并处理请求", ID: p.ID, TaskID: "x:" + strings.ReplaceAll(url.QueryEscape(nodeName), "+", "%20") + ":" + o.ID})
				}
			}
		}
	}
	if m.OnOutside != nil {
		m.OnOutside()
	}
}

// validOutside drops entries whose ids are malformed: a remote node is not
// trusted to keep them to the shape the UI builds commands from.
func validOutside(list []node.OutsideSession) []node.OutsideSession {
	out := make([]node.OutsideSession, 0, len(list))
	for _, o := range list {
		rt := map[string]string{"claude-code": "claude:", "codex": "codex:", "agy": "agy:"}[o.Runtime]
		if rt != "" && node.ValidOutsideID(o.SessionID) && o.ID == rt+o.SessionID {
			out = append(out, o)
		}
	}
	return out
}

func sameOutside(a, b []node.OutsideSession) bool {
	x, _ := json.Marshal(a)
	y, _ := json.Marshal(b)
	return string(x) == string(y)
}

// Outside lists the live and stopped outside sessions of every online node: needs you, working, then the rest by recency.
func (m *Manager) Outside() []OutsideSession {
	m.mu.RLock()
	var out []OutsideSession
	for name, s := range m.outside {
		if cur, online := m.nodes[name]; !online || cur != s.link {
			continue // offline, or listed by a connection since replaced
		}
		for _, o := range s.list {
			item := OutsideSession{OutsideSession: o, Node: name}
			if _, local := s.link.(LocalLink); !local && o.Control != nil && o.Control.OwnerInput {
				c := *o.Control
				c.OwnerInput = false
				c.TurnID = ""
				item.Control = &c
			}
			if o.State != node.OutsideIdle && o.Tool != "" {
				item.Activity = Activity(o.Tool, o.ToolInput)
			}
			out = append(out, item)
		}
	}
	m.mu.RUnlock()
	rank := map[string]int{node.OutsideNeeds: 0, node.OutsideWorking: 1, node.OutsideIdle: 2, node.OutsideStopped: 3}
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
	snap := m.outside[nodeName]
	online = online && snap.link == l
	listed := false
	for _, o := range snap.list {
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

func (l LocalLink) ControlOutside(ctx context.Context, r node.ControlRequest) error {
	return l.N.ControlOutside(ctx, r)
}
func (l *remoteLink) ControlOutside(ctx context.Context, r node.ControlRequest) error {
	return l.call(ctx, "outside_control", r)
}

func (m *Manager) ControlOutside(ctx context.Context, name string, r node.ControlRequest) error {
	m.mu.RLock()
	l := m.nodes[name]
	snap := m.outside[name]
	m.mu.RUnlock()
	if _, local := l.(LocalLink); (r.Action == "owner" || r.Action == "abort") && !local {
		return errors.New("本人输入仅支持本机节点")
	}
	if l != nil && l == snap.link {
		for _, o := range snap.list {
			if o.ID == r.ID && o.Control != nil && o.Control.Lease == r.Lease {
				ctx, cancel := context.WithTimeout(ctx, 18*time.Second)
				defer cancel()
				return l.ControlOutside(ctx, r)
			}
		}
	}
	return errors.New("会话不可操作或连接已更换，请刷新")
}

func (l LocalLink) NativeView(ctx context.Context, q node.NativeQuery) (node.NativeView, error) {
	return l.N.NativeView(ctx, q)
}
func (l *remoteLink) NativeView(ctx context.Context, q node.NativeQuery) (node.NativeView, error) {
	var view node.NativeView
	raw, err := l.callResult(ctx, "outside_native", q)
	if err == nil {
		err = json.Unmarshal(raw, &view)
	}
	return view, err
}
func (m *Manager) NativeView(ctx context.Context, name string, q node.NativeQuery) (node.NativeView, error) {
	m.mu.RLock()
	link, snap := m.nodes[name], m.outside[name]
	m.mu.RUnlock()
	reader, ok := link.(interface {
		NativeView(context.Context, node.NativeQuery) (node.NativeView, error)
	})
	if ok && snap.link == link && q.Lease != "" {
		for _, o := range snap.list {
			if o.ID == q.ID && o.Control != nil && o.Control.Lease == q.Lease {
				ctx, cancel := context.WithTimeout(ctx, 6*time.Second)
				defer cancel()
				return reader.NativeView(ctx, q)
			}
		}
	}
	return node.NativeView{}, ErrOutsideGone
}
