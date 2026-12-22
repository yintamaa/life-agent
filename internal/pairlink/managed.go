package pairlink

import (
	"crypto/rand"
	"encoding/hex"
	"net"
	"net/http"
	"net/netip"
	"os"
	"strings"
	"sync"
	"time"

	"github.com/gorilla/websocket"
	"github.com/yintamaa/life-agent/pkg/pairing"
)

// Resolve once at startup. Changing the distribution must never silently
// transfer an enabled relay to another operator.
func defaultRelay() string {
	if v, ok := os.LookupEnv("LIFEAGENT_DEFAULT_RELAY"); ok {
		return pairing.RelayRoot(strings.TrimSpace(v))
	}
	return pairing.DefaultRelay()
}

// ManagedRelay is a separate, explicitly selected service for public clients.
// Private Relay installations never accept this registration method. Limit
// handshakes, live connections and reservations in addition to the global cap.
func ManagedRelay() http.Handler {
	return newRelay("", &managedLimits{clients: make(map[netip.Addr]*clientLimit), aliases: make(map[string]reservation)})
}

type managedLimits struct {
	sync.Mutex
	clients map[netip.Addr]*clientLimit
	aliases map[string]reservation
}
type clientLimit struct {
	start          time.Time
	live, attempts int
}
type reservation struct {
	owner string
	until time.Time
}

func (m *managedLimits) acquire(r *http.Request, now time.Time) (release func()) {
	host, _, _ := net.SplitHostPort(r.RemoteAddr)
	ip, err := netip.ParseAddr(host)
	if err != nil {
		return nil
	}
	// A local reverse proxy must overwrite this header, never append to it.
	if ip.IsLoopback() && r.Header.Get("X-Real-IP") != "" {
		ip, err = netip.ParseAddr(r.Header.Get("X-Real-IP"))
		if err != nil {
			return nil
		}
	}
	ip = ip.Unmap()
	if ip.Is6() {
		ip = netip.PrefixFrom(ip, 64).Masked().Addr()
	}
	m.Lock()
	defer m.Unlock()
	v := m.clients[ip]
	if v == nil {
		if len(m.clients) >= 4096 {
			for k, c := range m.clients {
				if c.live == 0 && now.Sub(c.start) >= time.Minute {
					delete(m.clients, k)
				}
			}
			if len(m.clients) >= 4096 {
				return nil
			}
		}
		v = &clientLimit{start: now}
		m.clients[ip] = v
	}
	if now.Sub(v.start) >= time.Minute {
		v.start, v.attempts = now, 0
	}
	if v.live >= 48 || v.attempts >= 360 {
		return nil
	}
	v.live++
	v.attempts++
	return func() { m.Lock(); v.live--; m.Unlock() }
}

// Reserve both lookup routes together so two Hubs cannot split one code.
// The Hub also enforces its own deadline, single use and user confirmation.
func (m *managedLimits) reserve(code, owner string, now time.Time) bool {
	m.Lock()
	defer m.Unlock()
	if prev, ok := m.aliases[code]; ok && now.Before(prev.until) {
		return prev.owner == owner
	}
	if len(m.aliases) >= 1024 {
		for k, v := range m.aliases {
			if !now.Before(v.until) {
				delete(m.aliases, k)
			}
		}
		if len(m.aliases) >= 1024 {
			return false
		}
	}
	m.aliases[code] = reservation{owner, now.Add(4 * time.Minute)}
	return true
}

const challengePrefix = "verify:"

func (m *managedLimits) register(c *websocket.Conn, route string) bool {
	var nonce [32]byte
	rand.Read(nonce[:])
	challenge := hex.EncodeToString(nonce[:])
	deadline := time.Now().Add(8 * time.Second)
	c.SetReadDeadline(deadline)
	c.SetWriteDeadline(deadline)
	c.SetReadLimit(4096)
	defer c.SetReadLimit(frameLimit)
	if c.WriteMessage(websocket.TextMessage, []byte(challengePrefix+challenge)) != nil {
		return false
	}
	var p pairing.Registration
	if c.ReadJSON(&p) != nil {
		return false
	}
	owner, err := p.Owner(challenge, route)
	if err != nil {
		return false
	}
	if p.Code != "" && !m.reserve(p.Code, owner, time.Now()) {
		_ = c.WriteMessage(websocket.TextMessage, []byte("conflict"))
		return false
	}
	return true
}
