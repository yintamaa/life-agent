package pairlink

import (
	"context"
	"errors"
	"maps"
	"net"
	"slices"
	"sync"
	"time"

	"github.com/yintamaa/life-agent/pkg/pairing"
)

// The first verified address is also the migration path for old pairings.
// Only accept additional addresses from a successful pinned probe.
func nodeRoutes(p Peer) pairing.Routes {
	r := p.Routes
	if !r.Valid() {
		r = pairing.Routes{}
	}
	// Serve names are local, manually entered locations. They must not
	// weaken the checks on routes delivered by another computer.
	if !p.LAN && !p.Relay && r.Tailscale == "" {
		r.Tailscale = p.Address
	}
	if r == (pairing.Routes{}) {
		switch {
		case p.Relay:
			r.Relay = p.Address
		case pairing.PrivatePath(p.Address) == pairing.LAN:
			r.LAN = p.Address
		default:
			r.Tailscale = p.Address
		}
	}
	return r
}

func via(p Peer, kind pairing.Path, addr string) Peer {
	p.Address = addr
	p.Relay = kind == pairing.Relay
	p.LAN = !p.Relay && pairing.PrivatePath(addr) != ""
	return p
}

func (n *Node) probeRoutes(parent context.Context, p Peer) (Peer, []pairing.Check, error) {
	ctx, cancel := context.WithTimeout(parent, 6*time.Second)
	defer cancel()
	type result struct {
		err    error
		routes *pairing.Routes
	}
	results := map[pairing.Path]result{}
	var mu sync.Mutex
	checks := pairing.CheckRoutes(ctx, nodeRoutes(p), func(ctx context.Context, kind pairing.Path, addr string) error {
		ch, reply, err := n.connect(ctx, via(p, kind, addr), "probe", "")
		if ch != nil {
			ch.Close()
		}
		mu.Lock()
		results[kind] = result{err, reply.Routes}
		mu.Unlock()
		return err
	})
	best := pairing.Preferred(checks)
	if best == "" {
		for _, r := range results {
			if errors.Is(r.err, pairing.ErrRevoked) {
				return p, checks, pairing.ErrRevoked
			}
		}
		for _, k := range pairing.Paths() {
			if e := results[k].err; e != nil {
				return p, checks, e
			}
		}
		return p, checks, errors.New("没有可用的 Hub 地址，请重新配对")
	}
	if next := results[best].routes; next != nil && next.Valid() && *next != (pairing.Routes{}) {
		p.Routes = *next
	}
	return p, checks, nil
}

type nodePaths struct {
	n       *Node
	mu      sync.Mutex
	probing sync.Mutex
	target  Peer
	checks  []pairing.Check
	active  pairing.Path
	wake    chan struct{}
}

func newNodePaths(n *Node, p Peer) *nodePaths {
	return &nodePaths{n: n, target: p, wake: make(chan struct{}, 1)}
}
func (m *nodePaths) refresh() {
	select {
	case m.wake <- struct{}{}:
	default:
	}
}
func (m *nodePaths) view(online bool) []pairing.Check {
	m.mu.Lock()
	defer m.mu.Unlock()
	status := slices.Clone(m.checks)
	if len(status) == 0 {
		for _, p := range pairing.Paths() {
			c := pairing.Check{Kind: p, State: "unconfigured"}
			if nodeRoutes(m.target).Address(p) != "" {
				c.State = "checking"
			}
			status = append(status, c)
		}
	}
	for i := range status {
		status[i].Active = online && status[i].Kind == m.active
	}
	return status
}

func (m *nodePaths) probe(ctx context.Context) (Peer, []pairing.Check, error) {
	m.probing.Lock()
	defer m.probing.Unlock()
	m.mu.Lock()
	p := m.target
	m.mu.Unlock()
	next, checks, err := m.n.probeRoutes(ctx, p)
	if ctx.Err() != nil {
		return p, checks, ctx.Err()
	}
	if err == nil && nodeRoutes(next) != nodeRoutes(p) {
		// A legacy node learns the other routes on its first successful
		// heartbeat. Check them now, before selecting its one real stream.
		next, checks, err = m.n.probeRoutes(ctx, next)
	}
	m.mu.Lock()
	m.target, m.checks = next, checks
	m.mu.Unlock()
	return next, checks, err
}

func (m *nodePaths) dial(ctx context.Context) (net.Conn, error) {
	p, checks, err := m.probe(ctx)
	if err != nil {
		return nil, err
	}
	for _, c := range checks {
		if c.State != "online" {
			continue
		}
		addr := nodeRoutes(p).Address(c.Kind)
		if addr == "" {
			continue
		}
		var ch *pairing.Channel
		ch, _, err = m.n.connect(ctx, via(p, c.Kind, addr), "link", "")
		if err == nil {
			m.mu.Lock()
			m.active = c.Kind
			m.mu.Unlock()
			return ch, nil
		}
		if errors.Is(err, pairing.ErrRevoked) || ctx.Err() != nil {
			break
		}
	}
	if err == nil {
		err = errors.New("连接已变化，正在重新探测")
	}
	return nil, err
}

func (m *nodePaths) watch(ctx context.Context, rt *runtime) {
	ticker := time.NewTicker(20 * time.Second)
	defer ticker.Stop()
	failed := 0
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
		case <-m.wake:
		}
		p, checks, err := m.probe(ctx)
		if ctx.Err() != nil {
			return
		}
		// The owner can be waiting in stop() while holding its mutex.
		// Skip one cache write instead of blocking a target switch.
		n := m.n
		if err == nil && n.TryLock() {
			if old, ok := n.data.Peers[p.ID]; ok && n.running == rt && old.Routes != p.Routes {
				next := n.data
				next.Peers = maps.Clone(n.data.Peers)
				next.Peers[p.ID] = p
				_ = n.save(next)
			}
			n.Unlock()
		}
		m.mu.Lock()
		active := m.active
		m.mu.Unlock()
		if !rt.Online() {
			if err == nil {
				rt.Reconnect()
			}
			failed = 0
			continue
		}
		ok := slices.ContainsFunc(checks, func(c pairing.Check) bool { return c.Kind == active && c.State == "online" })
		if ok {
			failed = 0
		} else {
			failed++
		}
		// Keep healthy in-flight traffic on its existing connection. Only
		// interrupt a stalled path after repeated independent failures.
		if errors.Is(err, pairing.ErrRevoked) || (failed >= 2 && pairing.Preferred(checks) != "") {
			rt.Reconnect()
			failed = 0
		}
	}
}
