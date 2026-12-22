package pairing

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"net/netip"
	"net/url"
	"strconv"
	"strings"
	"sync"
	"time"
)

// Routes is the complete, credential-free address book for ONE pinned Hub.
// A relay URL never refers to an HTTP origin for workbench requests.
type Routes struct {
	LAN, Tailscale, Relay string
}

type Path string

const (
	LAN       Path = "lan"
	Tailscale Path = "tailscale"
	Relay     Path = "relay"
)

func Paths() [3]Path { return [3]Path{LAN, Tailscale, Relay} }

func (r Routes) Address(p Path) string {
	switch p {
	case LAN:
		return r.LAN
	case Tailscale:
		return r.Tailscale
	case Relay:
		return r.Relay
	}
	return ""
}

func (r *Routes) Set(p Path, address string) {
	switch p {
	case LAN:
		r.LAN = address
	case Tailscale:
		r.Tailscale = address
	case Relay:
		r.Relay = address
	}
}

var shared = netip.MustParsePrefix("100.64.0.0/10")

// IPPath classifies the address range, not the identity of a VPN provider.
// The host checks the actual local interface before enabling extra listeners.
func IPPath(ip string) Path {
	a, err := netip.ParseAddr(ip)
	if err != nil || !a.Is4() {
		return ""
	}
	if a.IsPrivate() {
		return LAN
	}
	if shared.Contains(a) {
		return Tailscale
	}
	return ""
}

func PrivatePath(origin string) Path {
	if !strings.HasPrefix(origin, "https://") {
		return ""
	}
	ap, err := netip.ParseAddrPort(strings.TrimPrefix(origin, "https://"))
	if err != nil || ap.Port() < FirstPort || ap.Port() >= FirstPort+Ports {
		return ""
	}
	return IPPath(ap.Addr().String())
}

// Advertised routes are narrower than a manually configured legacy endpoint.
// Never let a remote peer send an automatic probe to an arbitrary HTTP service.
func (r Routes) Valid() bool {
	if r.LAN != "" && PrivatePath(r.LAN) != LAN || r.Tailscale != "" && PrivatePath(r.Tailscale) != Tailscale {
		return false
	}
	if r.Relay != "" {
		u, err := url.Parse(r.Relay)
		if err != nil || u.Scheme != "https" || len(r.Relay) > 512 || strings.ContainsAny(r.Relay, "?#%\\") {
			return false
		}
		if strings.HasSuffix(u.Host, ":") || !strings.HasPrefix(r.Relay, "https://") || !relayHost(u.Hostname()) {
			return false
		}
		if u.Port() != "" {
			port, err := strconv.ParseUint(u.Port(), 10, 16)
			if err != nil || port == 0 {
				return false
			}
		}
		if _, err = Endpoint(r.Relay); err != nil {
			return false
		}
	}
	return true
}

// Only advertise origins that both native URL parsers accept. International
// DNS names must use their ASCII form. Allow IPv6 literals without zones.
func relayHost(host string) bool {
	if _, err := netip.ParseAddr(host); err == nil {
		return true
	}
	host = strings.TrimSuffix(host, ".")
	if len(host) > 253 {
		return false
	}
	for label := range strings.SplitSeq(host, ".") {
		if len(label) == 0 || len(label) > 63 || label[0] == '-' || label[len(label)-1] == '-' {
			return false
		}
		for _, ch := range label {
			if ch != '-' && !(ch >= '0' && ch <= '9' || ch >= 'a' && ch <= 'z' || ch >= 'A' && ch <= 'Z') {
				return false
			}
		}
	}
	return true
}

// PhoneRoute separates the old node lookup code from the mobile TLS tunnel.
// This is public routing metadata, never proof of identity or authorization.
func PhoneRoute(code string) string { return fingerprint([]byte("life-agent:phone:" + code)) }

// MultiInvite is a QR payload. The typed 12-character invitation is still
// usable without a camera. Keep the permanent discovery code out of it.
type MultiInvite struct {
	Code, Pin string
	Routes
}

func (m MultiInvite) QR() (string, error) {
	if !m.Routes.Valid() || len(m.Pin) != 64 || strings.Trim(m.Pin, "0123456789abcdef") != "" {
		return "", ErrCode
	}
	ap, _, err := ParseInvite(m.Code)
	if err != nil || m.Address(IPPath(ap.Addr().String())) != "https://"+ap.String() {
		return "", ErrCode
	}
	b, err := json.Marshal(m)
	if err != nil {
		return "", err
	}
	return "life-agent:pair:2:" + base64.RawURLEncoding.EncodeToString(b), nil
}

type Check struct {
	Kind      Path
	State     string
	CheckedAt int64  `json:",omitempty"`
	LatencyMS int64  `json:",omitempty"`
	Note      string `json:",omitempty"`
	Active    bool   `json:",omitempty"`
}

var ErrRevoked = errors.New("节点尚未获准或已撤销")

// CheckRoutes performs only independent, identity-checked probes. The caller
// owns cancellation, deadlines and the lifetime of the actual work stream.
func CheckRoutes(ctx context.Context, r Routes, probe func(context.Context, Path, string) error) []Check {
	checks := make([]Check, 3)
	var wg sync.WaitGroup
	for i, p := range Paths() {
		addr := r.Address(p)
		checks[i] = Check{Kind: p, State: "unconfigured"}
		if addr == "" {
			continue
		}
		wg.Go(func() {
			start := time.Now()
			err := probe(ctx, p, addr)
			c := Check{Kind: p, State: "online", CheckedAt: time.Now().Unix(), LatencyMS: max(1, time.Since(start).Milliseconds())}
			if err != nil {
				c.State, c.LatencyMS = "offline", 0
				if errors.Is(err, ErrRevoked) {
					c.State = "revoked"
				}
			}
			checks[i] = c
		})
	}
	wg.Wait()
	return checks
}

// Preferred never treats a revoked peer as temporarily offline. Probe results
// are ordered by cost, not response order. Writes must not be raced or replayed.
func Preferred(checks []Check) Path {
	for _, c := range checks {
		if c.State == "revoked" {
			return ""
		}
	}
	for _, p := range Paths() {
		for _, c := range checks {
			if c.Kind == p && c.State == "online" {
				return p
			}
		}
	}
	return ""
}
