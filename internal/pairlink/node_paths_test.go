package pairlink

import (
	"context"
	"errors"
	"net"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"sync/atomic"
	"testing"
	"time"

	"github.com/gorilla/websocket"
	"github.com/yintamaa/life-agent/internal/node"
	"github.com/yintamaa/life-agent/internal/store"
	"github.com/yintamaa/life-agent/internal/triage"
	"github.com/yintamaa/life-agent/internal/work"
	"github.com/yintamaa/life-agent/pkg/pairing"
)

type advertisedListener struct {
	net.Listener
	address *net.TCPAddr
}

func (l advertisedListener) Addr() net.Addr { return l.address }

func TestNodeRoutesKeepExplicitServeAddressSeparate(t *testing.T) {
	p := Peer{Address: "https://home.example.ts.net", Routes: pairing.Routes{LAN: "https://10.0.0.1:32160", Relay: "https://relay.example.org"}}
	r := nodeRoutes(p)
	if r.Tailscale != p.Address || r.LAN == "" || r.Relay == "" || !p.Routes.Valid() {
		t.Fatal(r)
	}
	p.Routes.Tailscale = "https://example.org"
	if r = nodeRoutes(p); r.Tailscale != p.Address || r.LAN != "" || r.Relay != "" {
		t.Fatal("accepted untrusted address book", r)
	}
	p = Peer{Address: "https://100.64.0.1:32160", LAN: true}
	if r = nodeRoutes(p); r.Tailscale != p.Address || r.LAN != "" {
		t.Fatal("legacy Tailscale address lost")
	}
}

// Run the real pairing, peer authentication, Node WebSocket and Hub API over
// loopback. Only the dial targets stand in for two private interfaces and
// the rendezvous. The real rendezvous is exercised separately in TestSwitch.
func TestNodeRoamsWithoutSwitchingHub(t *testing.T) {
	ctx := t.Context()
	filter, err := triage.New(triage.Config{})
	must(t, err)
	db, err := store.Open(filepath.Join(t.TempDir(), "trial.db"), filter)
	must(t, err)
	defer db.Close()
	h, err := NewHub(ctx, t.TempDir(), "test", work.New(db).ServePairedNode)
	must(t, err)
	cfg := node.Config{Name: "paired", DataDir: t.TempDir(), Outside: node.OutsideConfig{Disabled: true}}
	n, err := NewNode(ctx, cfg, "/bin/true", "", "")
	must(t, err)
	defer n.Close()
	const relay = "https://relay.example.org"
	h.data.Address = relay
	h.lan.links = map[pairing.Path]net.Listener{}
	h.lan.code, h.lan.until = "G008B03NQK8N", time.Now().Add(3*time.Minute)
	type endpoint struct {
		server *httptest.Server
		down   atomic.Bool
	}
	paths := map[pairing.Path]*endpoint{}
	for _, path := range pairing.Paths() {
		label := string(path)
		if path == pairing.Relay {
			label = relay
		}
		server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			ws, e := upgrade.Upgrade(w, r, nil)
			if e == nil {
				h.accept(ws, label)
			}
		}))
		defer server.Close()
		paths[path] = &endpoint{server: server}
		if path != pairing.Relay {
			ip := "192.168.1.11"
			if path == pairing.Tailscale {
				ip = "100.64.12.1"
			}
			h.lan.links[path] = advertisedListener{server.Listener, &net.TCPAddr{IP: net.ParseIP(ip), Port: 32160}}
		}
	}
	routes := h.routes()
	n.dial = func(ctx context.Context, addr, path, key, secret string, lan bool) (*websocket.Conn, error) {
		kind := pairing.PrivatePath(addr)
		if addr == relay {
			kind = pairing.Relay
		}
		if kind == "" || routes.Address(kind) != addr || (kind == pairing.Relay) == lan || secret != "" ||
			(lan && (path != "/link/direct" || key != "")) || (!lan && (path != "/link/join" || key != h.id.ID)) {
			t.Error("unexpected transport")
			return nil, errors.New("invalid route")
		}
		if paths[kind].down.Load() {
			return nil, errors.New("simulated cable loss")
		}
		return dial(ctx, paths[kind].server.URL, path, key, "")
	}
	must(t, n.act(Action{Op: "pair", Code: h.lan.code}))
	req, reverse := h.view().Requests[0], n.view().Requests[0]
	must(t, h.act(Action{Op: "approve", ID: req.Key, Code: reverse.Verify}))
	must(t, n.act(Action{Op: "confirm", ID: reverse.Key, Code: req.Verify}))
	if n.selected(h.id.ID).Routes != routes {
		t.Fatal("authorized discovery not persisted")
	}
	must(t, n.act(Action{Op: "switch", ID: h.id.ID}))
	original := n.running
	active := func(kind pairing.Path) bool {
		v := n.view()
		if v.Active != h.id.ID || v.Status != "已连接" || len(v.Checks) != 3 {
			return false
		}
		for _, c := range v.Checks {
			if c.Active && c.Kind == kind && c.State == "online" {
				return h.view().Peers[0].Path == kind
			}
		}
		return false
	}
	until(t, func() bool { return active(pairing.LAN) })
	for i, kind := range []pairing.Path{pairing.LAN, pairing.Tailscale} {
		paths[kind].down.Store(true)
		must(t, n.act(Action{Op: "check"}))
		until(t, func() bool { return n.view().Checks[i].State == "offline" })
		// One failed check alone must not interrupt live work.
		if n.view().Status != "已连接" {
			t.Fatal("premature reconnect")
		}
		must(t, n.act(Action{Op: "check"}))
		until(t, func() bool { return active(pairing.Paths()[i+1]) })
		if original != n.running {
			t.Fatal("roaming replaced the task runner or outbox")
		}
	}
	paths[pairing.LAN].down.Store(false)
	paths[pairing.Relay].down.Store(true)
	n.running.Reconnect()
	until(t, func() bool { return active(pairing.LAN) })
	paths[pairing.Relay].down.Store(false)
	must(t, h.act(Action{Op: "revoke", ID: req.ID}))
	until(t, func() bool { return n.view().Status != "已连接" })
	if err = n.probe(n.selected(h.id.ID)); !errors.Is(err, pairing.ErrRevoked) {
		t.Fatal("revocation failed", err)
	}
}
