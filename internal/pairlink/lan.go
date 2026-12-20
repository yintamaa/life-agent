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
	app                    func(bool, http.ResponseWriter, *http.Request)
	listener               net.Listener
	pin, code, qr, problem string
	until                  time.Time
	requests               map[string]map[*http.Request]context.CancelFunc
}

type Network struct {
	Host, Code, QR, Problem string
	Until                   time.Time
	Interfaces              []string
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

// ConfigureNetwork installs the authorized phone handler. Only restore a
// previous binding when a device is paired. Never auto-enroll a new device.
func (h *Hub) ConfigureNetwork(app func(bool, http.ResponseWriter, *http.Request)) {
	h.Lock()
	defer h.Unlock()
	h.lan.app = app
	h.lan.requests = make(map[string]map[*http.Request]context.CancelFunc)
	if h.hasLANPeer() {
		if err := h.listen(h.data.LANHost); err != nil {
			h.lan.problem = err.Error()
		}
	}
	go func() {
		<-h.ctx.Done()
		h.Lock()
		defer h.Unlock()
		h.closeNetwork()
	}()
}

func (h *Hub) hasLANPeer() bool {
	for _, p := range h.data.Peers {
		if p.LAN {
			return true
		}
	}
	return false
}

func (h *Hub) closeNetwork() {
	if h.lan.listener != nil {
		h.lan.listener.Close()
		h.lan.listener = nil
	}
	for id := range h.lan.requests {
		h.disconnectPhone(id)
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
	n := &Network{Interfaces: privateIPs(), Problem: h.lan.problem}
	if h.lan.listener != nil {
		n.Host = h.data.LANHost
		if time.Now().Before(h.lan.until) {
			n.Code = h.lan.code
			n.QR = h.lan.qr
			n.Until = h.lan.until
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

func (h *Hub) listen(host string) error {
	if h.ctx.Err() != nil || h.lan.app == nil {
		return errors.New("配对服务尚未就绪")
	}
	if h.lan.listener != nil && host == h.data.LANHost {
		return nil
	}
	available := false
	for _, ip := range privateIPs() {
		if ip == host {
			available = true
		}
	}
	if !available {
		return errors.New("请先连接 Wi-Fi 或局域网，再选择这台电脑的网络")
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
	}
	key, err := x509.ParseECPrivateKey(next.LANKey)
	if err != nil {
		return err
	}
	der, err := lanCertificate(host, key)
	if err != nil {
		return err
	}
	public, err := x509.MarshalPKIXPublicKey(&key.PublicKey)
	if err != nil {
		return err
	}
	var ln net.Listener
	start := next.LANPort
	if start < pairing.FirstPort || start >= pairing.FirstPort+pairing.Ports {
		start = pairing.FirstPort
	}
	for i := 0; i < pairing.Ports; i++ {
		port := pairing.FirstPort + (start-pairing.FirstPort+i)%pairing.Ports
		ln, err = net.ListenTCP("tcp4", &net.TCPAddr{IP: net.ParseIP(host), Port: port})
		if err == nil {
			next.LANHost, next.LANPort = host, port
			break
		}
	}
	if err != nil {
		return errors.New("配对端口暂不可用，请检查网络并重试")
	}
	if err = h.save(next); err != nil {
		ln.Close()
		return err
	}
	h.closeNetwork()
	h.lan.listener = ln
	h.lan.pin = fmt.Sprintf("%x", sha256.Sum256(public))
	h.lan.problem = ""
	// Refresh without stopping a long-lived listener or invalidating existing devices.
	cfg := &tls.Config{GetCertificate: rotatingCertificate(host, key, der, time.Now), MinVersion: tls.VersionTLS12}
	srv := http.Server{Handler: http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		h.Lock()
		current := h.lan.listener == ln
		h.Unlock()
		if !current {
			http.Error(w, "连接已关闭", 403)
			return
		}
		switch r.URL.Path {
		case "/link/direct":
			c, e := upgrade.Upgrade(w, r, nil)
			if e == nil {
				h.accept(c, lanTransport)
			}
		case "/link/phone":
			h.enroll(w, r)
		default:
			h.workbench(w, r)
		}
	}), ReadHeaderTimeout: 8 * time.Second, IdleTimeout: 45 * time.Second, MaxHeaderBytes: 32768}
	go func() { _ = srv.Serve(tls.NewListener(ln, cfg)); _ = srv.Close() }()
	return nil
}

func (h *Hub) endInvite() {
	h.lan.until = time.Time{}
	h.lan.code, h.lan.qr = "", ""
	for key, q := range h.pending {
		if q.LAN {
			delete(h.pending, key)
		}
	}
	if !h.hasLANPeer() {
		h.closeNetwork()
	}
}

func (h *Hub) invite(host string) error {
	if err := h.listen(host); err != nil {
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
	for key, q := range h.pending {
		if q.LAN {
			delete(h.pending, key)
		}
	}
	h.lan.code, h.lan.qr = code, base64.StdEncoding.EncodeToString(png)
	h.lan.until = time.Now().Add(3 * time.Minute)
	time.AfterFunc(3*time.Minute, func() {
		h.Lock()
		defer h.Unlock()
		if h.lan.code == code && !time.Now().Before(h.lan.until) {
			h.endInvite()
		}
	})
	return nil
}

func (h *Hub) validInvite(code string) bool {
	return code != "" && h.lan.code == code && time.Now().Before(h.lan.until)
}

type phoneRequest struct{ Op, Code, Name, ID, Key string }
type phoneReply struct{ State, Key, Name string }

// Enroll receives only a digest of a new client-generated credential. The
// credential is first sent after the desktop operator confirms the binding.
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
	h.Lock()
	defer h.Unlock()
	h.prune()
	state := phoneReply{State: "denied"}
	switch a.Op {
	case "pair":
		if time.Since(h.last) < time.Second || len(h.pending) >= 10 {
			http.Error(w, "请求频繁，请稍后重试", 429)
			return
		}
		h.last = time.Now()
		if !h.validInvite(a.Code) || strings.TrimSpace(a.Name) == "" || len(a.Name) > 100 {
			http.Error(w, "配对码错误或已过期", 403)
			return
		}
		if _, exists := h.data.Peers[a.ID]; exists {
			http.Error(w, "请重新发起配对", 409)
			return
		}
		q := h.request(Peer{ID: a.ID, Name: a.Name, LAN: true, Mobile: true}, "")
		q.Verify = pairing.PhoneDigits(h.lan.pin, a.ID, q.Key)
		h.pending[q.Key] = q
		state = phoneReply{"pending", q.Key, h.name}
	case "check", "cancel":
		if q, ok := h.pending[a.Key]; ok && q.Mobile && q.ID == a.ID {
			if a.Op == "cancel" {
				delete(h.pending, a.Key)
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
	if !ok || !p.Mobile || h.lan.listener == nil {
		h.Unlock()
		http.Error(w, "配对已撤销，请重新配对", 401)
		return
	}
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
