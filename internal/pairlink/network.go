package pairlink

import (
	"context"
	"crypto/sha256"
	"crypto/tls"
	"crypto/x509"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/netip"
	"os/exec"
	goruntime "runtime"
	"slices"
	"strings"
	"time"

	"github.com/gorilla/websocket"
	"github.com/yintamaa/life-agent/pkg/pairing"
)

type transportKey struct{}
type usage struct {
	path     pairing.Path
	seen     time.Time
	verified map[pairing.Path]time.Time
}

func pathOf(r *http.Request) pairing.Path {
	path, _ := r.Context().Value(transportKey{}).(pairing.Path)
	if path == "" {
		return pairing.LAN
	}
	return path
}
func (h *Hub) markUse(id string, p pairing.Path, work bool) {
	if h.lan.lastUse == nil {
		return
	}
	v := h.lan.lastUse[id]
	v.seen = time.Now()
	if v.verified == nil {
		v.verified = map[pairing.Path]time.Time{}
	}
	v.verified[p] = v.seen
	if work {
		v.path = p
	}
	h.lan.lastUse[id] = v
}

func listenerHost(ln net.Listener) string {
	if ln == nil {
		return ""
	}
	host, _, _ := net.SplitHostPort(ln.Addr().String())
	return host
}

// A 100.64/10 address alone can also be a carrier or an unrelated VPN.
// Probe the installed client outside the Hub lock, and only use a local IP.
func tailscaleIP(ctx context.Context, ips []string) string {
	if !slices.ContainsFunc(ips, func(ip string) bool { return pairing.IPPath(ip) == pairing.Tailscale }) {
		return ""
	}
	ifaces, _ := net.Interfaces()
	for _, iface := range ifaces {
		if !strings.HasPrefix(strings.ToLower(iface.Name), "tailscale") {
			continue
		}
		addrs, _ := iface.Addrs()
		for _, addr := range addrs {
			ip, _, _ := strings.Cut(addr.String(), "/")
			if verified := verifiedTailscaleIP(ips, ip); verified != "" {
				return verified
			}
		}
	}
	ctx, cancel := context.WithTimeout(ctx, 2*time.Second)
	defer cancel()
	raw, err := tailscaleCommand(ctx).Output()
	if err != nil {
		return ""
	}
	return verifiedTailscaleIP(ips, string(raw))
}

func verifiedTailscaleIP(ips []string, candidate string) string {
	ip := strings.TrimSpace(candidate)
	if pairing.IPPath(ip) == pairing.Tailscale && slices.Contains(ips, ip) {
		return ip
	}
	return ""
}

func tailscaleCommand(ctx context.Context) *exec.Cmd {
	return tailCommand(ctx, "ip", "-4")
}

func tailCommand(ctx context.Context, args ...string) *exec.Cmd {
	cmd := exec.CommandContext(ctx, "tailscale", args...)
	if goruntime.GOOS == "darwin" {
		// A Finder-launched Hub may not inherit the shell's CLI directory.
		if cmd.Err != nil {
			cmd = exec.CommandContext(ctx, "/Applications/Tailscale.app/Contents/MacOS/Tailscale", args...)
		}
		// The macOS binary also contains the GUI. A background Hub does
		// not have a terminal and must explicitly request CLI mode.
		cmd.Env = append(cmd.Environ(), "TAILSCALE_BE_CLI=1")
	}
	cmd.WaitDelay = 200 * time.Millisecond
	return cmd
}

func (h *Hub) dropPath(p pairing.Path) {
	ln := h.lan.links[p]
	if ln == nil {
		return
	}
	delete(h.lan.links, p)
	if h.lan.listener == ln {
		h.lan.listener = nil
	}
	ln.Close()
	for c, peer := range h.sessions {
		if peer.LAN && peer.Path == p {
			c.Close()
		}
	}
	for _, active := range h.lan.requests {
		for r, cancel := range active {
			if pathOf(r) == p {
				cancel()
			}
		}
	}
}

// Reconcile only previously enabled private listeners. Never bind wildcard,
// public addresses or unrelated virtual adapters when looking for Tailscale.
func (h *Hub) reconcile(ips []string) {
	if h.data.LANHost == "" && !h.data.Auto {
		return
	}
	defer h.syncDiscovery()
	previous := h.routes()
	primary := pairing.IPPath(h.data.LANHost)
	wanted := map[pairing.Path]string{}
	if slices.Contains(ips, h.data.LANHost) {
		wanted[primary] = h.data.LANHost
	}
	if h.data.Auto {
		if wanted[pairing.LAN] == "" {
			for _, ip := range ips {
				if pairing.IPPath(ip) == pairing.LAN {
					wanted[pairing.LAN] = ip
					break
				}
			}
		}
		if wanted[pairing.Tailscale] == "" && h.lan.tail != "" && slices.Contains(ips, h.lan.tail) {
			wanted[pairing.Tailscale] = h.lan.tail
		}
	}
	for path, ln := range h.lan.links {
		if listenerHost(ln) != wanted[path] {
			h.dropPath(path)
		}
	}
	h.lan.problem = ""
	for path, host := range wanted {
		if h.lan.links[path] != nil {
			continue
		}
		ln, err := h.openPrivate(host)
		if err != nil {
			h.lan.problem = err.Error()
			continue
		}
		h.lan.links[path] = ln
	}
	h.lan.listener = h.lan.links[primary]
	if h.lan.listener == nil && h.data.Auto {
		for _, path := range pairing.Paths() {
			if h.lan.links[path] != nil {
				h.lan.listener = h.lan.links[path]
				break
			}
		}
	}
	if h.lan.listener == nil {
		h.lan.problem = "原网络不可用，正在重试。可选择其他网络。"
	}
	if current := h.routes(); previous != current {
		h.lan.checks = nil
		if h.lan.code != "" && !h.relayOnly() {
			bound, _, err := pairing.ParseInvite(h.lan.code)
			if err != nil || current.Address(pairing.IPPath(bound.Addr().String())) != "https://"+bound.String() {
				h.endInvite()
				h.lan.problem = "网络已变化，请重新生成配对码。"
				return
			}
			h.updateQR()
		}
	}
}

func (h *Hub) routes() pairing.Routes {
	r := pairing.Routes{}
	for path, ln := range h.lan.links {
		r.Set(path, "https://"+ln.Addr().String())
	}
	if h.data.Address != "" && (pairing.Routes{Relay: h.data.Address}).Valid() {
		r.Relay = h.data.Address
	}
	return r
}

func (h *Hub) checkSoon() {
	select {
	case h.lan.wake <- struct{}{}:
	default:
	}
}

func (h *Hub) directEnabled() bool {
	return h.lan.standby || h.hasLANPeer() || h.lan.code != "" && !h.relayOnly()
}

func (h *Hub) networkLoop() {
	tick := time.NewTicker(20 * time.Second)
	defer tick.Stop()
	defer func() {
		h.Lock()
		defer h.Unlock()
		h.closeNetwork()
		for c := range h.lan.relayed {
			c.Close()
		}
	}()
	var lastIPs []string
	for h.ctx.Err() == nil {
		ips := privateIPs()
		h.Lock()
		tail := h.lan.tail
		expected := h.data.TailAccount
		h.Unlock()
		if !slices.Equal(lastIPs, ips) || tail == "" {
			tail = tailscaleIP(h.ctx, ips)
			lastIPs = ips
		}
		ip, _ := netip.ParseAddr(tail)
		account, _ := tailAudience(h.ctx, ip, expected)
		h.Lock()
		h.lan.tailAccount = account
		h.lan.tail = tail
		if h.directEnabled() {
			h.reconcile(ips)
		}
		routes, pin := h.routes(), h.lan.pin
		h.Unlock()
		ctx, cancel := context.WithTimeout(h.ctx, 6*time.Second)
		checks := pairing.CheckRoutes(ctx, routes, func(ctx context.Context, p pairing.Path, addr string) error {
			return h.checkPhoneTLS(ctx, p, addr, pin)
		})
		cancel()
		h.Lock()
		if routes == h.routes() {
			h.lan.checks = checks
		}
		h.Unlock()
		select {
		case <-h.ctx.Done():
			return
		case <-tick.C:
		case <-h.lan.wake:
		}
	}
}

func (h *Hub) relayStatus() string {
	if h.data.Address == "" {
		return "未启用中继"
	}
	keys := []string{h.id.ID}
	if !h.data.Managed {
		keys = append(keys, h.data.Code)
	}
	if h.lan.app != nil {
		if h.lan.pin == "" {
			return "无法读取手机配对身份，请检查工作台存储"
		}
		keys = append(keys, h.lan.pin)
		if !h.data.Managed {
			keys = append(keys, pairing.PhoneRoute(h.data.Code))
		}
	}
	status := "中继在线"
	for _, key := range keys {
		if issue := h.problems[key]; issue != "" {
			return issue
		}
		if !h.ready[key] {
			status = "中继连接中"
		}
	}
	return status
}

// Registration alone cannot tell whether the proxy forwards joins and
// inner TLS. Require a recent successful round trip before showing a code.
func (h *Hub) relayUsable() bool {
	if h.relayStatus() != "中继在线" {
		return false
	}
	for _, c := range h.lan.checks {
		if c.Kind == pairing.Relay {
			return c.State == "online" && c.CheckedAt > time.Now().Unix()-55
		}
	}
	return false
}

// ConnectionChecks is the read-only summary for an authenticated browser.
// Device names, addresses, local diagnostics and invitations stay on the Hub.
func (h *Hub) ConnectionChecks() []pairing.Check {
	h.Lock()
	defer h.Unlock()
	checks := h.hubChecks(h.relayStatus())
	for i := range checks {
		checks[i].Note = ""
	}
	return checks
}

func (h *Hub) hubChecks(status string) []pairing.Check {
	out := make([]pairing.Check, 0, 3)
	for _, path := range pairing.Paths() {
		c := pairing.Check{Kind: path, State: "unconfigured"}
		if path == pairing.Relay {
			if h.data.Address != "" {
				c.State = "checking"
				if h.lan.app != nil && h.routes().Relay == "" {
					c.State, c.Note = "offline", "手机中继需要 HTTPS 根地址，请在其他连接方式中更新。"
				}
				if h.lan.app == nil && status == "中继在线" {
					c.State = "online"
				}
				if h.lan.app != nil && h.problems[h.lan.pin] != "" {
					c.State, c.Note = "offline", h.problems[h.lan.pin]
				}
				if status != "中继在线" && status != "中继连接中" {
					c.State, c.Note = "offline", status
				}
			}
		} else if h.lan.links[path] != nil {
			c.State = "checking"
		} else if h.lan.app != nil {
			if path == pairing.LAN || h.lan.tail != "" {
				c.State = "idle"
			}
			if (h.directEnabled()) && (pairing.IPPath(h.data.LANHost) == path ||
				h.data.Auto && (path == pairing.LAN || h.lan.tail != "")) {
				c.State, c.Note = "offline", h.lan.problem
			}
		}
		if c.State == "checking" {
			for _, v := range h.lan.checks {
				if v.Kind == path && v.CheckedAt > time.Now().Unix()-55 {
					c = v
					break
				}
			}
		}
		out = append(out, c)
	}
	return out
}

// The loopback endpoint on a phone is a byte bridge only. TLS runs from the
// native OS client to this handler, including enrollment, SSE and file traffic.
// Neither the relay nor the local bridge gets a phone credential.
func (h *Hub) acceptPhone(ws *websocket.Conn, addr string) {
	defer ws.Close()
	select {
	case h.slots <- struct{}{}:
		defer func() { <-h.slots }()
	default:
		return
	}
	raw := wrap(ws)
	_ = raw.SetDeadline(time.Time{})
	h.Lock()
	if h.data.Address != addr || h.lan.app == nil || h.lan.key == nil || h.ctx.Err() != nil {
		h.Unlock()
		return
	}
	key := h.lan.key
	h.lan.relayed[raw] = true
	h.Unlock()
	defer func() { h.Lock(); delete(h.lan.relayed, raw); h.Unlock() }()
	der, err := lanCertificate("127.0.0.1", key)
	if err != nil {
		return
	}
	// net/http may expire a read to stop a background goroutine. Isolate
	// this from WebSocket readers, for which a timeout is permanent.
	a, b := net.Pipe()
	defer a.Close()
	defer b.Close()
	go func() { _, _ = io.Copy(b, raw); b.Close() }()
	go func() { _, _ = io.Copy(raw, b); raw.Close() }()
	secure := tls.Server(a, &tls.Config{MinVersion: tls.VersionTLS12, Certificates: []tls.Certificate{{Certificate: [][]byte{der}, PrivateKey: key}}})
	done := make(chan struct{})
	srv := phoneServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		h.Lock()
		ok := h.data.Address == addr && h.lan.relayed[raw]
		h.Unlock()
		if !ok {
			http.Error(w, "中继已停用", 403)
			return
		}
		h.phoneRequest(w, r, pairing.Relay)
	}))
	srv.ConnState = func(_ net.Conn, s http.ConnState) {
		if s == http.StateClosed {
			close(done)
		}
	}
	_ = srv.Serve(&onceListener{Conn: secure})
	select {
	case <-done:
	case <-h.ctx.Done():
	}
}

func phoneServer(handler http.Handler) *http.Server {
	return &http.Server{Handler: handler, ReadHeaderTimeout: 8 * time.Second, IdleTimeout: 45 * time.Second, MaxHeaderBytes: 32768}
}

func (h *Hub) phoneRequest(w http.ResponseWriter, r *http.Request, path pairing.Path) {
	r = r.WithContext(context.WithValue(r.Context(), transportKey{}, path))
	switch r.URL.Path {
	case "/link/direct":
		if path == pairing.Relay {
			http.NotFound(w, r)
			return
		}
		c, e := upgrade.Upgrade(w, r, nil)
		if e == nil {
			h.accept(c, string(path))
		}
	case "/link/health":
		if r.Method != http.MethodGet {
			http.NotFound(w, r)
			return
		}
		w.Header().Set("Cache-Control", "no-store")
		w.WriteHeader(http.StatusNoContent)
	case "/link/phone":
		h.enroll(w, r)
	case "/pairing", "/api/pairing", "/api/this-node", "/api/node":
		http.NotFound(w, r)
	default:
		h.workbench(w, r)
	}
}

// Check a real TLS round trip back to our own private listener or phone relay.
// Pin before sending anything. No bearer token or management request is used.
func (h *Hub) checkPhoneTLS(ctx context.Context, path pairing.Path, addr, pin string) error {
	t := &http.Transport{DisableKeepAlives: true}
	defer t.CloseIdleConnections()
	t.DialTLSContext = func(ctx context.Context, network, hostport string) (net.Conn, error) {
		host, _, err := net.SplitHostPort(hostport)
		if err != nil {
			return nil, err
		}
		var raw net.Conn
		if path == pairing.Relay {
			c, err := h.dialRelay(ctx, addr, "/link/join", pin, "")
			if err != nil {
				return nil, err
			}
			raw = wrap(c)
			host = "127.0.0.1"
		} else {
			raw, err = (&net.Dialer{}).DialContext(ctx, network, hostport)
			if err != nil {
				return nil, err
			}
		}
		tlsConn := tls.Client(raw, &tls.Config{MinVersion: tls.VersionTLS12, InsecureSkipVerify: true,
			VerifyConnection: func(state tls.ConnectionState) error {
				if len(state.PeerCertificates) != 1 {
					return errors.New("invalid chain")
				}
				cert := state.PeerCertificates[0]
				if pin != fmt.Sprintf("%x", sha256.Sum256(cert.RawSubjectPublicKeyInfo)) {
					return errors.New("unexpected hub identity")
				}
				pool := x509.NewCertPool()
				pool.AddCert(cert)
				_, err := cert.Verify(x509.VerifyOptions{Roots: pool, DNSName: host})
				return err
			}})
		if err := tlsConn.HandshakeContext(ctx); err != nil {
			raw.Close()
			return nil, err
		}
		return tlsConn, nil
	}
	req, err := http.NewRequestWithContext(ctx, "GET", strings.TrimSuffix(addr, "/")+"/link/health", nil)
	if err != nil {
		return err
	}
	resp, err := t.RoundTrip(req)
	if err != nil {
		return err
	}
	resp.Body.Close()
	if resp.StatusCode != http.StatusNoContent {
		return errors.New("invalid health reply")
	}
	return nil
}
