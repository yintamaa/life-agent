package pairlink

import (
	"context"
	"encoding/json"
	"errors"
	"net"
	"net/netip"
	"slices"
	"strings"
	"time"

	"github.com/yintamaa/life-agent/pkg/pairing"
)

// Publication is bound to one direct invitation, never to a saved pairing.
// A single request consumes the public marker even if it is later rejected.
type publication struct {
	id     string
	cancel context.CancelFunc
	routes pairing.Routes
	failed bool
}

func (h *Hub) hide() {
	if d := h.lan.beacon; d != nil {
		d.cancel()
		h.lan.beacon = nil
	}
}

func (h *Hub) publish() error {
	if h.lan.code == "" || h.relayOnly() || !time.Now().Before(h.lan.until) || len(h.pending) > 0 {
		return errors.New("请先处理待确认的设备，或重新生成直连码")
	}
	h.hide()
	ctx, cancel := context.WithDeadline(h.ctx, h.lan.until)
	d := &publication{id: pairing.NewBeacon(), cancel: cancel, routes: h.routes()}
	h.lan.beacon = d
	for _, path := range []pairing.Path{pairing.LAN, pairing.Tailscale} {
		ap, err := netip.ParseAddrPort(strings.TrimPrefix(d.routes.Address(path), "https://"))
		if err != nil {
			continue
		}
		go func() {
			var err error
			if path == pairing.LAN {
				err = advertiseLAN(ctx, d.id, ap)
			} else {
				err = advertiseTail(ctx, d.id, ap)
			}
			if ctx.Err() == nil && err != nil {
				h.Lock()
				defer h.Unlock()
				if h.lan.beacon == d {
					d.failed = true
				}
			}
		}()
	}
	return nil
}

func (h *Hub) takeBeacon(id string, path pairing.Path) bool {
	d := h.lan.beacon
	if d == nil || id != d.id || !time.Now().Before(h.lan.until) || h.relayOnly() ||
		(path != pairing.LAN && path != pairing.Tailscale) || d.routes.Address(path) == "" || h.routes().Address(path) != d.routes.Address(path) {
		return false
	}
	h.hide()
	return true
}

// Tailscale has no LAN multicast. Unicast a temporary service record to
// the local user's online devices only, without scanning or querying peers.
func ownPeers(raw []byte, local netip.Addr) []netip.Addr {
	type peer struct {
		UserID       uint64
		Online       bool
		Tags         []string
		TailscaleIPs []netip.Addr
	}
	var s struct {
		BackendState string
		Self         peer
		Peer         map[string]peer
	}
	if json.Unmarshal(raw, &s) != nil || s.BackendState != "Running" || !s.Self.Online || s.Self.UserID == 0 || len(s.Self.Tags) > 0 ||
		!slices.Contains(s.Self.TailscaleIPs, local) || pairing.IPPath(local.String()) != pairing.Tailscale {
		return nil
	}
	var out []netip.Addr
	for _, p := range s.Peer {
		if !p.Online || len(p.Tags) > 0 || p.UserID != s.Self.UserID {
			continue
		}
		for _, ip := range p.TailscaleIPs {
			if ip != local && pairing.IPPath(ip.String()) == pairing.Tailscale {
				out = append(out, ip)
				break
			}
		}
		if len(out) == 64 {
			break
		}
	}
	return out
}

func advertiseTail(ctx context.Context, id string, ap netip.AddrPort) error {
	n, ok := pairing.Candidate(id, ap, pairing.Tailscale)
	if !ok {
		return net.ErrClosed
	}
	conn, err := net.ListenUDP("udp4", net.UDPAddrFromAddrPort(netip.AddrPortFrom(ap.Addr(), 0)))
	if err != nil {
		return err
	}
	defer conn.Close()
	data := []byte(n.Datagram())
	tick := time.NewTicker(3 * time.Second)
	defer tick.Stop()
	var peers []netip.Addr
	for i := 0; ctx.Err() == nil; i++ {
		if i%4 == 0 {
			c, cancel := context.WithTimeout(ctx, 2*time.Second)
			raw, err := tailCommand(c, "status", "--json").Output()
			cancel()
			if err != nil {
				return err
			}
			peers = ownPeers(raw, ap.Addr())
		}
		for _, ip := range peers {
			if ctx.Err() != nil {
				return nil
			}
			_, _ = conn.WriteToUDPAddrPort(data, netip.AddrPortFrom(ip, pairing.BeaconPort))
		}
		select {
		case <-ctx.Done():
		case <-tick.C:
		}
	}
	return nil
}

// Browsing is leased by a visible local pairing page. No receiver runs on
// an idle node, and opening the page never announces this computer.
var nativeBrowse func(context.Context, int, func(pairing.Nearby, bool))

type browser struct {
	list   pairing.NearbyList
	until  time.Time
	cancel context.CancelFunc
}

func (n *Node) browse() {
	now := time.Now()
	if n.browser != nil && now.Before(n.browser.until) {
		n.browser.until = now.Add(7 * time.Second)
		return
	}
	if n.browser != nil {
		n.browser.cancel()
	}
	ctx, cancel := context.WithCancel(n.ctx)
	b := &browser{list: pairing.NearbyList{}, until: now.Add(7 * time.Second), cancel: cancel}
	n.browser = b
	go func() {
		defer cancel()
		for {
			n.Lock()
			wait := time.Until(b.until)
			if wait <= 0 && n.browser == b {
				n.browser = nil
			}
			n.Unlock()
			if wait <= 0 {
				return
			}
			select {
			case <-ctx.Done():
				return
			case <-time.After(wait):
			}
		}
	}()
	go func() {
		seen := map[int]bool{}
		for _, iface := range localLANs() {
			if seen[iface.Index] {
				continue
			}
			if nativeBrowse != nil {
				seen[iface.Index] = true
				go nativeBrowse(ctx, iface.Index, func(row pairing.Nearby, gone bool) { n.observe(b, row, gone) })
				continue
			}
			conn, err := multicast(iface)
			if err == nil {
				seen[iface.Index] = true
				go queryServices(ctx, conn)
				go n.receiveNearby(ctx, b, conn, pairing.LAN)
			}
		}
		if ip := tailscaleIP(ctx, privateIPs()); ip != "" && ctx.Err() == nil {
			conn, err := net.ListenUDP("udp4", &net.UDPAddr{IP: net.ParseIP(ip), Port: pairing.BeaconPort})
			if err == nil {
				n.receiveNearby(ctx, b, conn, pairing.Tailscale)
			}
		}
	}()
}

func (n *Node) receiveNearby(ctx context.Context, b *browser, conn *net.UDPConn, path pairing.Path) {
	defer conn.Close()
	stop := context.AfterFunc(ctx, func() { conn.Close() })
	defer stop()
	buf := make([]byte, 1501)
	for ctx.Err() == nil {
		size, addr, err := conn.ReadFromUDPAddrPort(buf)
		if err != nil {
			return
		}
		if path == pairing.LAN {
			if addr.Port() != 5353 || !strings.Contains(string(buf[:size]), "_moki-hub") {
				continue
			}
			readAnnouncements(buf[:size], addr.Addr(), func(row pairing.Nearby, gone bool) {
				n.observe(b, row, gone)
			})
		} else if row, ok := pairing.ParseDatagram(string(buf[:size]), addr.Addr()); ok {
			n.observe(b, row, false)
		}
	}
}

func (n *Node) observe(b *browser, c pairing.Nearby, goodbye bool) {
	if n.isOwnBeacon(c.ID) {
		return
	}
	n.Lock()
	defer n.Unlock()
	if n.browser == b {
		b.list.Observe(c, time.Now(), goodbye)
	}
}

func (n *Node) isOwnBeacon(id string) bool {
	if n.host == nil {
		return false
	}
	n.host.Lock()
	defer n.host.Unlock()
	return n.host.lan.beacon != nil && n.host.lan.beacon.id == id
}
