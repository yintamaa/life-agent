package pairlink

import (
	"context"
	"encoding/json"
	"net"
	"net/netip"
	"slices"
	"strings"
	"time"

	"github.com/yintamaa/life-agent/pkg/pairing"
)

// A public locator follows a private listener, never an authorization.
// Its lifetime is independent of pairing codes, requests and approvals.
type publication struct {
	id, address string
	cancel      context.CancelFunc
	failed      bool
}

func stopPublication(p **publication) {
	if *p != nil {
		(*p).cancel()
		*p = nil
	}
}

func (h *Hub) hide() {
	stopPublication(&h.lan.beacon)
	stopPublication(&h.lan.tailBeacon)
}

// Called under the Hub lock. Never open a listener or change network policy
// to advertise. Only a deliberate Tailscale invitation can send VPN hints.
func (h *Hub) syncDiscovery() {
	if h.data.Hidden || h.ctx.Err() != nil {
		h.hide()
		return
	}
	routes := h.routes()
	h.advertise(&h.lan.beacon, routes.LAN, pairing.LAN)
	tail := ""
	if h.lan.shareTail && h.validInvite(h.lan.code) && !h.relayOnly() &&
		pairing.IPPath(listenerHost(h.lan.listener)) == pairing.Tailscale {
		tail = routes.Tailscale
	}
	h.advertise(&h.lan.tailBeacon, tail, pairing.Tailscale)
}

func (h *Hub) advertise(slot **publication, address string, path pairing.Path) {
	if d := *slot; d != nil && d.address == address && !d.failed {
		return
	}
	stopPublication(slot)
	if address == "" || pairing.PrivatePath(address) != path {
		return
	}
	ap, _ := netip.ParseAddrPort(strings.TrimPrefix(address, "https://"))
	ctx, cancel := context.WithCancel(h.ctx)
	d := &publication{id: pairing.NewBeacon(), cancel: cancel, address: address}
	*slot = d
	go func() {
		if path == pairing.LAN {
			_ = advertiseLAN(ctx, d.id, ap)
		} else {
			_ = advertiseTail(ctx, d.id, ap)
		}
		// A failed registration is retried by the network loop, without
		// restarting the other path or generating an invitation.
		h.Lock()
		defer h.Unlock()
		if *slot == d && ctx.Err() == nil {
			d.failed = true
		}
	}()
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
	return n.host.lan.beacon != nil && n.host.lan.beacon.id == id || n.host.lan.tailBeacon != nil && n.host.lan.tailBeacon.id == id
}
