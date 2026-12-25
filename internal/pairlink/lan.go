package pairlink

import (
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/sha256"
	"crypto/tls"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"math/big"
	"net"
	"net/http"
	"net/netip"
	"slices"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/skip2/go-qrcode"
	"github.com/yintamaa/life-agent/pkg/pairing"
)

// The private-network listener never inherits the local Hub's loopback trust.
// Its only public routes are enrollment and the TLS-authenticated node tunnel.
type localNetwork struct {
	standby                bool // startup listeners without an invitation or device grant
	beacon, tailBeacon     *publication
	tailAccount            uint64 // verified by the network loop, never supplied by a client
	app                    func(bool, http.ResponseWriter, *http.Request)
	listener               net.Listener // primary address for typed invitations
	links                  map[pairing.Path]net.Listener
	key                    *ecdsa.PrivateKey
	tail                   string
	checks                 []pairing.Check
	wake                   chan struct{}
	legacyQR               string
	share                  string
	cancelAliases          context.CancelFunc
	qrRoutes               pairing.Routes
	lastUse                map[string]usage
	relayed                map[*stream]bool
	pin, code, qr, problem string
	until                  time.Time
	requests               map[string]map[*http.Request]context.CancelFunc
}

type Network struct {
	Display                           string
	PersonalDirect                    bool `json:",omitempty"`
	TailVisible, TailAvailable        bool
	Beacon, TailBeacon                string `json:",omitempty"`
	Hidden                            bool
	DiscoveryFailed                   bool `json:",omitempty"`
	RelayOnly, Ready                  bool
	Share                             string `json:",omitempty"`
	InviteProblem                     string `json:",omitempty"`
	Host, Code, QR, LegacyQR, Problem string
	Tailscale                         string
	Until                             time.Time
	Interfaces                        []string
}

func privateIPs() []string {
	var out []string
	interfaces, _ := net.Interfaces()
	for _, i := range interfaces {
		if i.Flags&net.FlagUp == 0 || i.Flags&net.FlagLoopback != 0 {
			continue
		}
		addrs, _ := i.Addrs()
		for _, a := range addrs {
			p, e := netip.ParsePrefix(a.String())
			if e != nil {
				continue
			}
			ip := p.Addr().Unmap()
			if _, e := pairing.Invite(netip.AddrPortFrom(ip, pairing.FirstPort), "000000000"); e == nil {
				out = append(out, ip.String())
			}
		}
	}
	// Prefer home routers to VPNs and virtual interfaces. The user can switch.
	rank := func(s string) int {
		switch {
		case strings.HasPrefix(s, "192.168."):
			return 0
		case strings.HasPrefix(s, "10."):
			return 1
		case strings.HasPrefix(s, "172."):
			return 2
		}
		return 3
	}
	sort.SliceStable(out, func(i, j int) bool { return rank(out[i]) < rank(out[j]) })
	return out
}

// ConfigureNetwork prepares both private paths on a fresh Hub or one
// already set to automatic. Preserve single-address and relay-only choices.
func (h *Hub) ConfigureNetwork(app func(bool, http.ResponseWriter, *http.Request)) {
	h.Lock()
	defer h.Unlock()
	h.lan.app = app
	h.lan.requests = make(map[string]map[*http.Request]context.CancelFunc)
	h.lan.wake = make(chan struct{}, 1)
	h.lan.relayed = make(map[*stream]bool)
	h.lan.links = make(map[pairing.Path]net.Listener)
	h.lan.lastUse = make(map[string]usage)
	if len(h.data.Peers) == 0 {
		h.lan.standby = h.data.Auto || (h.data.LANHost == "" && h.data.Address == "" && len(h.data.LANKey) == 0)
		if h.lan.standby {
			h.data.Auto = true
		}
	}
	if h.hasLANPeer() && h.data.LANHost != "" {
		if err := h.listen(h.data.LANHost, h.data.Auto); err != nil {
			h.lan.problem = err.Error()
		}
	}
	if h.data.Address != "" {
		if err := h.ensureKey(); err != nil {
			h.lan.problem = err.Error()
		} else {
			h.restart()
		}
	}
	go h.networkLoop()
}

func (h *Hub) hasLANPeer() bool {
	for _, p := range h.data.Peers {
		if p.LAN || h.data.Auto || h.data.Private {
			return true
		}
	}
	return false
}

func (h *Hub) closeNetwork() {
	h.hide()
	h.lan.standby = false
	for path, ln := range h.lan.links {
		ln.Close()
		delete(h.lan.links, path)
	}
	if h.lan.listener != nil {
		h.lan.listener.Close()
		h.lan.listener = nil
	}
	for _, requests := range h.lan.requests {
		for req, cancel := range requests {
			if pathOf(req) != pairing.Relay {
				cancel()
			}
		}
	}
	for c, p := range h.sessions {
		if p.LAN {
			c.Close()
		}
	}
}

func (h *Hub) disconnectPhone(id string) {
	for _, cancel := range h.lan.requests[id] {
		cancel()
	}
	delete(h.lan.requests, id)
}

func (h *Hub) networkView() *Network {
	if h.lan.app == nil {
		return nil
	}
	n := &Network{Display: h.data.Display, Interfaces: privateIPs(), Tailscale: h.lan.tail, Problem: h.lan.problem}
	if h.lan.listener != nil {
		n.Host = listenerHost(h.lan.listener)
	}
	n.Hidden = h.data.Hidden
	n.PersonalDirect = h.personalReady()
	n.TailVisible, n.TailAvailable = !n.Hidden && h.lan.tailAccount != 0 && h.tailAvailable(), h.tailAvailable()
	if d := h.lan.beacon; d != nil {
		n.Beacon = pairing.BeaconLabel(d.id)
		n.DiscoveryFailed = d.failed
	}
	if d := h.lan.tailBeacon; d != nil {
		if !d.failed {
			n.TailBeacon = pairing.BeaconLabel(d.id)
		}
		n.DiscoveryFailed = n.DiscoveryFailed || d.failed
	}
	if time.Now().Before(h.lan.until) && (h.lan.listener != nil || h.relayOnly()) {
		n.Code, n.QR, n.LegacyQR = h.lan.code, h.lan.qr, h.lan.legacyQR
		n.Until, n.Share, n.RelayOnly, n.Ready = h.lan.until, h.lan.share, h.relayOnly(), true
		if n.RelayOnly {
			n.Ready = h.relayUsable()
			for _, key := range []string{n.Code, pairing.PhoneRoute(n.Code)} {
				if !h.ready[key] {
					n.Ready = false
					if h.problems[key] != "" {
						n.InviteProblem = h.problems[key]
					}
				}
			}
			if !n.Ready {
				n.QR, n.Share = "", ""
			}
		}
	}
	return n
}

func lanCertificate(host string, key *ecdsa.PrivateKey) ([]byte, error) {
	// A self-signed certificate uses the subject as its issuer. Some Java
	// clients reject an empty issuer before the app can check the pinned key.
	now := time.Now()
	cert := &x509.Certificate{
		SerialNumber: big.NewInt(1),
		Subject:      pkix.Name{CommonName: "Life Agent Hub"},
		NotBefore:    now.Add(-24 * time.Hour),
		// Apple TLS policy rejects the old ten-year LAN leaf. The pinned key survives renewal.
		NotAfter:    now.AddDate(0, 0, 180),
		IPAddresses: []net.IP{net.ParseIP(host)},
		KeyUsage:    x509.KeyUsageDigitalSignature,
		ExtKeyUsage: []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth},
	}
	return x509.CreateCertificate(rand.Reader, cert, cert, &key.PublicKey, key)
}

func rotatingCertificate(host string, key *ecdsa.PrivateKey, der []byte, now func() time.Time) func(*tls.ClientHelloInfo) (*tls.Certificate, error) {
	var mu sync.Mutex
	current := &tls.Certificate{Certificate: [][]byte{der}, PrivateKey: key}
	refresh := now().AddDate(0, 0, 90)
	return func(*tls.ClientHelloInfo) (*tls.Certificate, error) {
		mu.Lock()
		defer mu.Unlock()
		if !now().Before(refresh) {
			next, err := lanCertificate(host, key)
			if err != nil {
				return nil, err
			}
			current = &tls.Certificate{Certificate: [][]byte{next}, PrivateKey: key}
			refresh = now().AddDate(0, 0, 90)
		}
		return current, nil
	}
}

func (h *Hub) ensureKey() error {
	if h.lan.key != nil {
		return nil
	}
	next := h.data
	if len(next.LANKey) == 0 {
		key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
		if err != nil {
			return err
		}
		next.LANKey, err = x509.MarshalECPrivateKey(key)
		if err != nil {
			return err
		}
		if err = h.save(next); err != nil {
			return err
		}
	}
	key, err := x509.ParseECPrivateKey(next.LANKey)
	if err != nil {
		return err
	}
	public, err := x509.MarshalPKIXPublicKey(&key.PublicKey)
	if err != nil {
		return err
	}
	h.lan.key = key
	h.lan.pin = fmt.Sprintf("%x", sha256.Sum256(public))
	return nil
}

func (h *Hub) openPrivate(host string) (net.Listener, error) {
	if h.ctx.Err() != nil || h.lan.app == nil {
		return nil, errors.New("配对服务尚未就绪")
	}
	if pairing.IPPath(host) == "" {
		return nil, errors.New("请选择可用的私网地址")
	}
	if err := h.ensureKey(); err != nil {
		return nil, err
	}
	key := h.lan.key
	der, err := lanCertificate(host, key)
	if err != nil {
		return nil, err
	}
	start := h.data.LANPort
	if start < pairing.FirstPort || start >= pairing.FirstPort+pairing.Ports {
		start = pairing.FirstPort
	}
	for i := 0; i < pairing.Ports; i++ {
		port := pairing.FirstPort + (start-pairing.FirstPort+i)%pairing.Ports
		ln, err := net.ListenTCP("tcp4", &net.TCPAddr{IP: net.ParseIP(host), Port: port})
		if err != nil {
			continue
		}
		cfg := &tls.Config{GetCertificate: rotatingCertificate(host, key, der, time.Now), MinVersion: tls.VersionTLS12}
		path := pairing.IPPath(host)
		srv := phoneServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			h.Lock()
			current := h.lan.links[path] == ln
			h.Unlock()
			if !current {
				http.Error(w, "连接已关闭", 403)
				return
			}
			h.phoneRequest(w, r, path)
		}))
		go func() { _ = srv.Serve(tls.NewListener(ln, cfg)); _ = srv.Close() }()
		return ln, nil
	}
	return nil, errors.New("配对端口暂不可用，请检查所选网络并重试")
}

func (h *Hub) listen(host string, auto bool) error {
	ips := privateIPs()
	if !slices.Contains(ips, host) {
		return errors.New("请先连接 Wi-Fi 或可互访的私网，再选择这台电脑的网络")
	}
	path := pairing.IPPath(host)
	ln := h.lan.links[path]
	created := ln == nil || listenerHost(ln) != host
	if created {
		var err error
		ln, err = h.openPrivate(host)
		if err != nil {
			return err
		}
	}
	next := h.data
	next.Auto, next.LANHost, next.LANPort = auto, host, ln.Addr().(*net.TCPAddr).Port
	if !auto && h.data.Auto && len(next.Peers) != 0 {
		next.Private = true
	}
	if next.Auto != h.data.Auto || next.LANHost != h.data.LANHost || next.LANPort != h.data.LANPort {
		if err := h.save(next); err != nil {
			if created {
				ln.Close()
			}
			return err
		}
	}
	if old := h.lan.links[path]; old != nil && old != ln {
		h.dropPath(path)
	}
	h.lan.standby = false
	h.lan.links[path], h.lan.listener = ln, ln
	h.lan.checks = nil
	h.lan.problem = ""
	// listen is also used by "换一个码". Retire that invitation before
	// replacing the listener so reconcile cannot close the new address.
	if h.lan.code != "" {
		h.clearInvite()
	}
	h.reconcile(ips)
	h.checkSoon()
	return nil
}

func (h *Hub) clearInvite() {
	if h.lan.cancelAliases != nil {
		h.lan.cancelAliases()
		h.lan.cancelAliases = nil
		for _, key := range []string{h.lan.code, pairing.PhoneRoute(h.lan.code)} {
			delete(h.ready, key)
			delete(h.problems, key)
		}
	}
	h.lan.share = ""
	h.lan.until = time.Time{}
	h.lan.qrRoutes = pairing.Routes{}
	h.lan.code, h.lan.qr, h.lan.legacyQR = "", "", ""
	for key, q := range h.pending {
		if q.Limited {
			delete(h.pending, key)
		}
	}
}

func (h *Hub) endInvite() {
	h.clearInvite()
	if !h.hasLANPeer() {
		// Automatic mode already listens before any code is issued. Return
		// to standby on cancel/expiry without turning a code into a grant.
		if h.data.Auto {
			h.lan.standby = true
			return
		}
		h.closeNetwork()
	}
}

func (h *Hub) invite(host string, auto bool) error {
	if err := h.listen(host, auto); err != nil {
		return err
	}
	code, err := pairing.Invite(h.lan.listener.Addr().(*net.TCPAddr).AddrPort(), pairing.Code())
	if err != nil {
		return err
	}
	png, err := qrcode.Encode("life-agent:pair:1:"+code+":"+h.lan.pin, qrcode.Medium, 512)
	if err != nil {
		return err
	}
	h.lan.code, h.lan.qr, h.lan.legacyQR = code, base64.StdEncoding.EncodeToString(png), ""
	h.lan.qrRoutes = pairing.Routes{}
	h.updateQR()
	h.expireInvite(code)
	return nil
}

func (h *Hub) expireInvite(code string) {
	h.lan.until = time.Now().Add(3 * time.Minute)
	time.AfterFunc(3*time.Minute, func() {
		h.Lock()
		defer h.Unlock()
		if h.lan.code == code && !time.Now().Before(h.lan.until) {
			h.endInvite()
		}
	})
}

// A relay invitation uses the same one-device gate as private invitations,
// but must never enable a private listener or expose a permanent code.
func (h *Hub) relayOnly() bool { return pairing.IsMatchCode(h.lan.code) }

func (h *Hub) relayInvite() error {
	addr := pairing.RelayRoot(h.data.Address)
	if addr == "" || h.lan.app == nil || h.lan.pin == "" {
		return errors.New("请先启用可用的 HTTPS 公网中继")
	}
	if !h.relayUsable() {
		return errors.New("中继尚未连上，请检查接入状态后重试")
	}
	code := pairing.Code()
	for code == h.data.Code || code == h.lan.code {
		code = pairing.Code()
	}
	share, err := (pairing.RelayInvite{Code: code, Pin: h.lan.pin, Node: h.id.ID, Relay: addr}).QR()
	if err != nil {
		return err
	}
	png, err := qrcode.Encode(share, qrcode.Medium, 512)
	if err != nil {
		return err
	}
	h.endInvite()
	h.lan.code, h.lan.qr, h.lan.share = code, base64.StdEncoding.EncodeToString(png), share
	h.expireInvite(code)
	ctx, cancel := context.WithDeadline(h.ctx, h.lan.until)
	h.lan.cancelAliases = cancel
	h.waitFor(ctx, code, code, false)
	h.waitFor(ctx, pairing.PhoneRoute(code), code, true)
	return nil
}

func (h *Hub) limitRequest(q Request) Request {
	q.Limited = true
	if h.lan.until.Before(q.Until) {
		q.Until = h.lan.until
	}
	h.pending[q.Key] = q
	return q
}

// Alternate paths can become available while the user is scanning. The
// typed code belongs to its original address and cannot silently change.
func (h *Hub) updateQR() {
	if h.lan.code == "" || h.relayOnly() {
		return
	}
	r := h.routes()
	if r == h.lan.qrRoutes {
		return
	}
	h.lan.qrRoutes = r
	if h.lan.legacyQR != "" {
		h.lan.qr, h.lan.legacyQR = h.lan.legacyQR, ""
	}
	if r.Relay == "" && (r.LAN == "" || r.Tailscale == "") {
		return
	}
	payload, err := (pairing.MultiInvite{Code: h.lan.code, Pin: h.lan.pin, Routes: r}).QR()
	if err != nil {
		return
	}
	if alt, err := qrcode.Encode(payload, qrcode.Medium, 512); err == nil {
		h.lan.legacyQR, h.lan.qr = h.lan.qr, base64.StdEncoding.EncodeToString(alt)
	}
}

func (h *Hub) validInvite(code string) bool {
	return code != "" && h.lan.code == code && time.Now().Before(h.lan.until)
}

type phoneRequest struct{ Op, Code, Name, ID, Key string }
type phoneReply struct {
	State, Key, Name string
	Remaining        int  `json:",omitempty"`
	Automatic        bool `json:",omitempty"`
}

func phoneEndpoints(r *http.Request) (netip.AddrPort, netip.AddrPort, bool) {
	local, _ := r.Context().Value(http.LocalAddrContextKey).(net.Addr)
	remote, err := netip.ParseAddrPort(r.RemoteAddr)
	return endpoint(local), remote, err == nil && pathOf(r) == pairing.Tailscale && r.TLS != nil
}

// Enroll receives only a digest of a new client-generated credential.
// The phone sends its credential only after the Hub approves the binding.
func (h *Hub) enroll(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	if r.Method != "POST" || r.Header.Get("Origin") != "" {
		http.Error(w, "请在手机 App 中配对", 403)
		return
	}
	var a phoneRequest
	if json.NewDecoder(http.MaxBytesReader(w, r.Body, 1024)).Decode(&a) != nil {
		http.Error(w, "请求无效", 400)
		return
	}
	if b, e := hex.DecodeString(a.ID); e != nil || len(b) != 32 {
		http.Error(w, "设备标识无效", 400)
		return
	}
	var binding personalBinding
	if a.Op == "personal" {
		local, remote, ok := phoneEndpoints(r)
		if !ok {
			http.Error(w, errPersonal.Error(), 403)
			return
		}
		var err error
		binding, err = h.personalSource(r.Context(), a.Code, local, remote)
		if err != nil {
			http.Error(w, errPersonal.Error(), 403)
			return
		}
	} else if a.Op == "check" {
		// Keep the existing pending/check protocol. A phone that loses the
		// first reply or cancels before checking leaves no grant on disk.
		h.Lock()
		q := h.pending[a.Key]
		h.Unlock()
		if q.automatic && q.Mobile && q.ID == a.ID {
			local, remote, ok := phoneEndpoints(r)
			if !ok || local != q.binding.local || remote.Addr() != q.binding.remote.Addr() ||
				!q.binding.valid(r.Context(), h.lookup) {
				http.Error(w, errPersonal.Error(), 403)
				return
			}
			binding = q.binding
		}
	}
	h.Lock()
	defer h.Unlock()
	if h.updating {
		http.Error(w, errUpdating.Error(), http.StatusServiceUnavailable)
		return
	}
	h.prune()
	state := phoneReply{State: "denied"}
	switch a.Op {
	case "nearby":
		http.Error(w, "请升级手机应用并输入电脑显示的 12 位配对码", http.StatusForbidden)
		return
	case "pair", "personal":
		platform := "Android"
		if strings.HasPrefix(r.UserAgent(), "LifeAgentIOS/") {
			platform = "iOS"
		}
		var q Request
		if a.Op == "personal" {
			var err error
			q, err = h.requestPersonal(Peer{ID: a.ID, Name: a.Name, LAN: true, Mobile: true, Platform: platform, Path: pairing.Tailscale}, binding)
			if err != nil {
				http.Error(w, err.Error(), 403)
				return
			}
		} else {
			if time.Since(h.last) < time.Second || len(h.pending) >= 10 {
				http.Error(w, "请求频繁，请稍后重试", 429)
				return
			}
			h.last = time.Now()
			viaRelay := pathOf(r) == pairing.Relay
			match := viaRelay && !h.data.Managed && h.data.Address != "" && a.Code == h.data.Code
			limited := h.validInvite(a.Code) && (!h.relayOnly() || viaRelay)
			if (!match && !limited) || strings.TrimSpace(a.Name) == "" || len(a.Name) > 100 {
				http.Error(w, "配对码错误或已过期", 403)
				return
			}
			if _, exists := h.data.Peers[a.ID]; exists {
				http.Error(w, "请重新发起配对", 409)
				return
			}
			q = h.request(Peer{ID: a.ID, Name: a.Name, LAN: limited && !h.relayOnly(), Mobile: true, Relay: viaRelay, Platform: platform, Path: pathOf(r)}, "")
			q.Verify = pairing.PhoneDigits(h.lan.pin, a.ID, q.Key)
			h.pending[q.Key] = q
			if limited {
				q = h.limitRequest(q)
			}
		}
		remaining := (time.Until(q.Until) + time.Second - 1) / time.Second
		state = phoneReply{State: "pending", Key: q.Key, Name: h.workspaceNameLocked(), Remaining: max(1, int(remaining)), Automatic: q.automatic}
	case "check", "cancel":
		if q, ok := h.pending[a.Key]; ok && q.Mobile && q.ID == a.ID {
			if a.Op == "cancel" {
				delete(h.pending, a.Key)
			} else if q.automatic {
				if binding != q.binding {
					http.Error(w, errPersonal.Error(), 403)
					return
				}
				if err := h.saveAutomatic(q); err != nil {
					http.Error(w, err.Error(), http.StatusServiceUnavailable)
					return
				}
				state.State = "approved"
			} else {
				state.State = "pending"
			}
		} else if p, ok := h.data.Peers[a.ID]; ok && p.Mobile && a.Op == "check" {
			state.State = "approved"
		}
	default:
		http.Error(w, "无效操作", 400)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(state)
}

func (h *Hub) workbench(w http.ResponseWriter, r *http.Request) {
	auth := r.Header.Get("Authorization")
	if !strings.HasPrefix(auth, "Bearer ") || r.Header.Get("Origin") != "" || r.Header.Get("Upgrade") != "" {
		http.Error(w, "请使用已授权的客户端", 401)
		return
	}
	id := fmt.Sprintf("%x", sha256.Sum256([]byte(strings.TrimPrefix(auth, "Bearer "))))
	h.Lock()
	p, ok := h.data.Peers[id]
	if !ok || !p.Mobile || h.lan.app == nil || (h.lan.listener == nil && pathOf(r) != pairing.Relay && len(h.lan.links) == 0) {
		h.Unlock()
		http.Error(w, "配对已撤销，请重新配对", 401)
		return
	}
	if r.URL.Path == "/link/routes" && r.Method == http.MethodGet {
		routes := h.routes()
		h.markUse(id, pathOf(r), false)
		h.Unlock()
		w.Header().Set("Cache-Control", "no-store")
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(routes)
		return
	}
	h.markUse(id, pathOf(r), true)
	ctx, cancel := context.WithCancel(r.Context())
	if h.lan.requests[id] == nil {
		h.lan.requests[id] = map[*http.Request]context.CancelFunc{}
	}
	active := h.lan.requests[id]
	active[r] = cancel
	h.Unlock()
	defer func() { cancel(); h.Lock(); delete(active, r); h.Unlock() }()
	r.Header.Del("Authorization")
	h.lan.app(p.Manage, w, r.WithContext(ctx))
}
