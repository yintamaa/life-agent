package pairlink

import (
	"context"
	"net"
	"net/netip"
	"strings"
	"time"

	"github.com/yintamaa/life-agent/pkg/pairing"
)

// A public locator follows a private listener, never an authorization.
// Its lifetime is independent of pairing codes, requests and approvals.
type publication struct {
	id, address, display string
	account              uint64
	cancel               context.CancelFunc
	failed               bool
}

func stopPublication(p **publication) {
	if *p != nil {
		(*p).cancel()
		*p = nil
	}
}

func (h *Hub) hide() {
	h.clearPersonalRequests()
	stopPublication(&h.lan.beacon)
	stopPublication(&h.lan.tailBeacon)
}

// Called under the Hub lock. Never open a listener or change network policy
// to advertise. VPN hints require a saved opt-in or a current invitation.
func (h *Hub) clearPersonalRequests() {
	for key, q := range h.pending {
		if q.Personal != "" {
			delete(h.pending, key)
		}
	}
}

func (h *Hub) syncDiscovery() {
	if h.data.Hidden || h.ctx.Err() != nil {
		h.hide()
		return
	}
	routes := h.routes()
	h.advertise(&h.lan.beacon, routes.LAN, pairing.LAN, 0)
	tail := ""
	temporary := h.lan.shareTail && h.validInvite(h.lan.code) && !h.relayOnly() &&
		listenerHost(h.lan.listener) == h.lan.tail
	if h.tailAvailable() && (h.data.TailAccount != 0 || temporary) {
		tail = routes.Tailscale
	}
	before := h.lan.tailBeacon
	h.advertise(&h.lan.tailBeacon, tail, pairing.Tailscale, h.data.TailAccount)
	if before != h.lan.tailBeacon {
		h.clearPersonalRequests()
	}
}

func (h *Hub) tailAvailable() bool {
	return h.lan.tail != "" && listenerHost(h.lan.links[pairing.Tailscale]) == h.lan.tail
}

func (h *Hub) advertise(slot **publication, address string, path pairing.Path, account uint64) {
	var id string
	if d := *slot; d != nil && d.address == address && d.display == h.data.Display && !d.failed {
		if d.account == account {
			return
		}
		// Upgrading a temporary hint must not invalidate the selected row.
		id = d.id
	}
	stopPublication(slot)
	if address == "" || pairing.PrivatePath(address) != path {
		return
	}
	ap, _ := netip.ParseAddrPort(strings.TrimPrefix(address, "https://"))
	ctx, cancel := context.WithCancel(h.ctx)
	if id == "" {
		id = pairing.NewBeacon()
	}
	pin := h.lan.pin
	d := &publication{id: id, cancel: cancel, address: address, account: account, display: h.data.Display}
	*slot = d
	go func() {
		if path == pairing.LAN {
			_ = advertiseLAN(ctx, d.id, ap, d.display)
		} else {
			_ = advertiseTail(ctx, d.id, ap, account, pin, d.display)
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

// Read only the local client. A saved decision belongs to the personal
// account that made it, never to the next account to use this computer.
func tailAudience(ctx context.Context, ip netip.Addr, expected uint64) (uint64, []netip.Addr) {
	if pairing.IPPath(ip.String()) != pairing.Tailscale {
		return 0, nil
	}
	return pairing.TailscaleAudience(tailStatus(ctx), ip, expected)
}

func advertiseTail(ctx context.Context, id string, ap netip.AddrPort, account uint64, pin, display string) error {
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
	var details []byte
	for i := 0; ctx.Err() == nil; i++ {
		if i%4 == 0 {
			raw := tailStatus(ctx)
			current, targets := pairing.TailscaleAudience(raw, ap.Addr(), account)
			if current == 0 {
				return net.ErrClosed
			}
			peers = targets
			// Only persistent opt-in publishes a pinned personal route.
			// A temporary invitation stays compatible with the code flow.
			if account != 0 {
				label := display
				if label == "" {
					label = pairing.TailscaleName(raw, ap.Addr(), account)
				}
				details = []byte(n.PersonalDatagram(pin, label))
			}
		}
		for _, ip := range peers {
			if ctx.Err() != nil {
				return nil
			}
			dst := netip.AddrPortFrom(ip, pairing.BeaconPort)
			if len(details) != 0 {
				_, _ = conn.WriteToUDPAddrPort(details, dst)
			}
			_, _ = conn.WriteToUDPAddrPort(data, dst)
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
