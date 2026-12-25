package pairlink

import (
	"context"
	"crypto/sha256"
	"crypto/tls"
	"errors"
	"fmt"
	"maps"
	"net"
	"net/netip"
	"strings"
	"time"

	"github.com/yintamaa/life-agent/pkg/pairing"
)

var errPersonal = errors.New("无法核实同账号个人设备，请检查两端的 Tailscale，刷新后重试或改用配对码")

type personalLookup func(context.Context, netip.Addr, netip.Addr) (pairing.PersonalDevice, bool)

func tailStatus(ctx context.Context) []byte {
	ctx, cancel := context.WithTimeout(ctx, 2*time.Second)
	defer cancel()
	raw, err := tailCommand(ctx, "status", "--json").Output()
	if err != nil {
		return nil
	}
	return raw
}

func lookupPersonal(ctx context.Context, local, remote netip.Addr) (pairing.PersonalDevice, bool) {
	if local == remote || pairing.IPPath(remote.String()) != pairing.Tailscale || pairing.IPPath(local.String()) != pairing.Tailscale {
		return pairing.PersonalDevice{}, false
	}
	ctx, cancel := context.WithTimeout(ctx, 4*time.Second)
	defer cancel()
	raw := tailStatus(ctx)
	if len(raw) == 0 {
		return pairing.PersonalDevice{}, false
	}
	return whois(ctx, raw, local, remote)
}

func whois(ctx context.Context, raw []byte, local, remote netip.Addr) (pairing.PersonalDevice, bool) {
	ctx, cancel := context.WithTimeout(ctx, 2*time.Second)
	defer cancel()
	w, err := tailCommand(ctx, "whois", "--json", remote.String()).Output()
	if err != nil {
		return pairing.PersonalDevice{}, false
	}
	return pairing.TailscaleIdentity(raw, w, local, remote)
}

// Socket addresses stay in memory. The local trust store saves only
// a pair-scoped device ref to enforce revocations.
type personalBinding struct {
	device        pairing.PersonalDevice
	local, remote netip.AddrPort
	beacon        string
}

func endpoint(addr net.Addr) netip.AddrPort {
	if a, ok := addr.(*net.TCPAddr); ok && a != nil {
		return netip.AddrPortFrom(a.AddrPort().Addr().Unmap(), a.AddrPort().Port())
	}
	return netip.AddrPort{}
}

func (b personalBinding) valid(ctx context.Context, lookup personalLookup) bool {
	if b.device.Ref == "" || b.device.Account == 0 || b.device.Name == "" || lookup == nil {
		return false
	}
	current, ok := lookup(ctx, b.local.Addr(), b.remote.Addr())
	return ok && current == b.device
}

// Caller holds the lock. Never infer the transport from a forwarded
// address, including Tailscale Serve and the public relay.
func (h *Hub) personalReady() bool {
	d := h.lan.tailBeacon
	return !h.updating && !h.data.Hidden && h.tailAvailable() && d != nil && !d.failed &&
		d.account != 0 && d.account == h.lan.tailAccount && pairing.BeaconLabel(d.id) != ""
}

func (h *Hub) personalVisible(b personalBinding) bool {
	d := h.lan.tailBeacon
	return h.personalReady() && d.account == b.device.Account &&
		pairing.BeaconLabel(b.beacon) != "" && d.id == b.beacon &&
		d.address == "https://"+b.local.String() && pairing.IPPath(b.remote.Addr().String()) == pairing.Tailscale
}

// Admission and confirmation are separate. Check the actual socket and
// current opted-in listener both before and after the out-of-lock lookup.
func (h *Hub) personalSource(ctx context.Context, id string, local, remote netip.AddrPort) (personalBinding, error) {
	b := personalBinding{local: local, remote: remote, beacon: id}
	h.Lock()
	b.device.Account = h.lan.tailAccount
	h.prune()
	if !h.personalVisible(b) || time.Since(h.last) < time.Second || len(h.pending) >= 10 {
		h.Unlock()
		return personalBinding{}, errPersonal
	}
	h.last = time.Now()
	h.Unlock()
	device, ok := h.lookup(ctx, local.Addr(), remote.Addr())
	if !ok || device.Account != b.device.Account || device.Ref == "" || device.Name == "" {
		return personalBinding{}, errPersonal
	}
	b.device = device
	return b, nil
}

func (h *Hub) requestPersonal(p Peer, b personalBinding) (Request, error) {
	if !h.personalVisible(b) || p.Path != pairing.Tailscale || !p.LAN || p.Relay ||
		p.ID == "" || p.ID == h.id.ID || strings.TrimSpace(p.Name) != p.Name || p.Name == "" || len(p.Name) > 100 ||
		!p.Mobile && p.Name == h.localName || len(h.pending) >= 10 {
		return Request{}, errPersonal
	}
	if _, exists := h.data.Peers[p.ID]; exists {
		return Request{}, errors.New("这台设备已经配对，请查看已保存的设备")
	}
	automatic := h.data.Personal.Allows(p.ID, b.device)
	var superseded string
	for _, q := range h.pending {
		// A phone may lose the initial reply (and thus its check key).
		// Only a fresh verification of the same device can retire it.
		if automatic && p.Mobile && q.automatic && q.Mobile &&
			q.binding.device == b.device && q.binding.beacon == b.beacon {
			superseded = q.Key
			continue
		}
		if q.ID == p.ID || q.binding.device.Ref == b.device.Ref {
			return Request{}, errors.New("已有配对请求，请在电脑确认或取消")
		}
	}
	delete(h.pending, superseded)
	q := h.request(p, "")
	q.Personal, q.binding = b.device.Name, b
	q.automatic = automatic
	h.pending[q.Key] = q
	return q, nil
}

// Only a verified, explicitly requested personal pairing can reach here.
// Keep the same peer and permission constraints as manual approval.
func (h *Hub) saveAutomatic(q Request) error {
	if !q.automatic || !h.personalVisible(q.binding) || !h.data.Personal.Allows(q.ID, q.binding.device) ||
		q.Manage || q.Relay || !q.LAN || q.Path != pairing.Tailscale || h.data.Peers[q.ID].ID != "" {
		return errPersonal
	}
	next := h.data
	next.Peers = maps.Clone(next.Peers)
	if err := next.addPeer(q); err != nil {
		return err
	}
	if err := h.save(next); err != nil {
		return errors.New("无法保存配对，请检查电脑的磁盘权限和可用空间后重试")
	}
	h.lan.standby = false
	delete(h.pending, q.Key)
	h.checkSoon()
	return nil
}

func (h *Hub) personalNode(c *stream, id string, v hello, addr string) (bool, error) {
	if addr != tailTransport || c == nil {
		return false, errPersonal
	}
	b, err := h.personalSource(h.ctx, v.Code, endpoint(c.LocalAddr()), endpoint(c.RemoteAddr()))
	if err != nil {
		return false, err
	}
	h.Lock()
	defer h.Unlock()
	// The reply may have been lost after saving. The same authenticated
	// node can finish, but a different key or device cannot replace it.
	if p, ok := h.data.Peers[id]; ok && !p.Mobile && p.Name == v.Name && h.personalVisible(b) &&
		h.data.Personal.Devices[id] == b.device.Ref && h.data.Personal.Allows(p.ID, b.device) {
		return true, nil
	}
	q, err := h.requestPersonal(Peer{ID: id, Name: v.Name, LAN: true, Path: pairing.Tailscale}, b)
	if err != nil || !q.automatic {
		return false, err
	}
	if err := h.saveAutomatic(q); err != nil {
		delete(h.pending, q.Key)
		return false, err
	}
	return true, nil
}

// Before sending a Node name over the inner mutual TLS channel, verify the
// advertised outer key, the actual TCP destination and the local VPN owner.
func (n *Node) personalTarget(raw net.Conn, row pairing.Nearby) (personalBinding, error) {
	c, ok := raw.(*tls.Conn)
	if !ok || row.Path != pairing.Tailscale || row.Device == "" || row.Pin == "" {
		return personalBinding{}, errPersonal
	}
	local, remote := endpoint(c.LocalAddr()), endpoint(c.RemoteAddr())
	certs := c.ConnectionState().PeerCertificates
	if row.Address != "https://"+remote.String() || len(certs) != 1 ||
		fmt.Sprintf("%x", sha256.Sum256(certs[0].RawSubjectPublicKeyInfo)) != row.Pin ||
		certs[0].VerifyHostname(remote.Addr().String()) != nil || time.Now().Before(certs[0].NotBefore) || time.Now().After(certs[0].NotAfter) {
		return personalBinding{}, errPersonal
	}
	d, ok := n.lookup(n.ctx, local.Addr(), remote.Addr())
	if !ok || d.Ref != row.Device || d.Name == "" {
		return personalBinding{}, errPersonal
	}
	return personalBinding{local: local, remote: remote, device: d, beacon: row.ID}, nil
}
