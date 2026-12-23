package pairlink

import (
	"bytes"
	"context"
	"crypto/sha256"
	"crypto/tls"
	"crypto/x509"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/gorilla/websocket"
	"github.com/yintamaa/life-agent/internal/node"
	"github.com/yintamaa/life-agent/pkg/pairing"
)

// Only the outer test WebSocket trusts the ephemeral HTTPS server. Nothing
// is installed in system trust and the two pinned inner protocols are real.
func localRelay(t *testing.T, handler http.Handler) (string, relayDialer) {
	t.Helper()
	ts := httptest.NewTLSServer(handler)
	t.Cleanup(ts.Close)
	roots := x509.NewCertPool()
	roots.AddCert(ts.Certificate())
	d := websocket.Dialer{TLSClientConfig: &tls.Config{RootCAs: roots}, HandshakeTimeout: 3 * time.Second}
	return ts.URL, func(ctx context.Context, address, path, route, secret string) (*websocket.Conn, error) {
		if address != ts.URL {
			return nil, fmt.Errorf("unrecognized relay")
		}
		header := http.Header{"X-Pair-Route": {route}}
		if secret != "" {
			header.Set("Authorization", "Bearer "+secret)
		}
		c, _, err := d.DialContext(ctx, "wss"+strings.TrimPrefix(ts.URL, "https")+path, header)
		return c, err
	}
}

func TestManagedPhoneInvite(t *testing.T) {
	var requests atomic.Int32
	svc := ManagedRelay()
	address, dialer := localRelay(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "" || r.Header.Get("Cookie") != "" || r.URL.RawQuery != "" {
			t.Error("credentials on outer transport")
		}
		requests.Add(1)
		svc.ServeHTTP(w, r)
	}))
	t.Setenv("LIFEAGENT_DEFAULT_RELAY", address+"/")
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	dir := t.TempDir()
	h, err := newHub(ctx, dir, "Desktop", nil, dialer)
	must(t, err)
	h.ConfigureNetwork(func(manage bool, w http.ResponseWriter, r *http.Request) {
		if manage || r.Header.Get("Authorization") != "" {
			t.Error("unexpected grant")
		}
		fmt.Fprint(w, "today")
	})
	v := h.view()
	if v.DefaultRelay != address || v.Address != "" || requests.Load() != 0 {
		t.Fatal("reading panel contacted relay")
	}
	if h.act(Action{Op: "relay", Address: "https://other.example.org", UseDefault: true}) == nil {
		t.Fatal("address substitution")
	}
	if h.act(Action{Op: "relay", Address: address, UseDefault: true, Secret: "private"}) == nil {
		t.Fatal("secret passed to managed service")
	}
	must(t, h.act(Action{Op: "relay", Address: address, UseDefault: true}))
	until(t, func() bool { v := h.view(); return v.Status == "中继在线" && v.Checks[2].State == "online" })
	if !h.view().Managed {
		t.Fatal("lost mode")
	}
	h.Lock()
	checks := h.lan.checks
	h.lan.checks = []pairing.Check{{Kind: pairing.Relay, State: "offline", CheckedAt: time.Now().Unix()}}
	if h.relayUsable() || h.relayInvite() == nil {
		t.Error("accepted invitation on registered but unreachable service")
	}
	h.lan.checks = checks
	h.Unlock()
	must(t, h.act(Action{Op: "invite", Relay: true}))
	until(t, func() bool { return h.view().Network.Ready })
	n := h.view().Network
	i, err := pairing.ParseRelayInvite(n.Share)
	must(t, err)
	if !n.RelayOnly || n.QR == "" || n.Host != "" || n.LegacyQR != "" || n.Code != i.Code || i.Code == v.Code || i.Relay != address || i.Node != h.id.ID {
		t.Fatal("unexpected relay-only invitation")
	}
	h.Lock()
	if h.lan.listener != nil || len(h.lan.links) > 0 || h.hasLANPeer() {
		t.Error("relay invitation opened private access")
	}
	phoneKey := pairing.PhoneRoute(i.Code)
	h.ready[phoneKey] = false
	if hidden := h.networkView(); hidden.Ready || hidden.Share != "" || hidden.QR != "" {
		t.Error("still offered disconnected invitation")
	}
	h.ready[phoneKey] = true
	if restored := h.networkView(); !restored.Ready || restored.Share != n.Share || restored.QR != n.QR {
		t.Error("reconnection changed live invitation")
	}
	h.Unlock()
	token := "phone-sample"
	id := fmt.Sprintf("%x", sha256.Sum256([]byte(token)))
	typed := relayPhoneWith(t, dialer, address, pairing.PhoneRoute(i.Code), i.Pin)
	stable := relayPhoneWith(t, dialer, address, i.Pin, i.Pin)
	post := func(c *http.Client, p phoneRequest, want int) phoneReply {
		t.Helper()
		b, _ := json.Marshal(p)
		res, e := c.Post("https://127.0.0.1/link/phone", "application/json", bytes.NewReader(b))
		must(t, e)
		defer res.Body.Close()
		if res.StatusCode != want {
			t.Fatalf("%s: got %d want %d", p.Op, res.StatusCode, want)
		}
		var q phoneReply
		if want == 200 {
			must(t, json.NewDecoder(res.Body).Decode(&q))
		}
		return q
	}
	reset := func() { h.Lock(); h.last = time.Time{}; h.Unlock() }
	read := func(want int) {
		t.Helper()
		req, _ := http.NewRequest("GET", "https://127.0.0.1/", nil)
		req.Header.Set("Authorization", "Bearer "+token)
		res, e := stable.Do(req)
		must(t, e)
		defer res.Body.Close()
		b, e := io.ReadAll(res.Body)
		must(t, e)
		if res.StatusCode != want || want == 200 && string(b) != "today" {
			t.Fatalf("workbench %d", res.StatusCode)
		}
	}
	read(401)
	post(stable, phoneRequest{Op: "pair", ID: id, Name: "sample", Code: v.Code}, 403)
	reset()
	a := phoneRequest{Op: "pair", Code: i.Code, ID: id, Name: "sample"}
	q := post(typed, a, 200)
	if q.Remaining < 100 || q.Remaining > 120 || !h.view().Requests[0].Limited {
		t.Fatal("missing deadline")
	}
	must(t, h.act(Action{Op: "cancel-invite"}))
	if len(h.view().Requests) != 0 || h.view().Network.Share != "" {
		t.Fatal("cancelled invitation live")
	}
	reset()
	post(stable, a, 403)
	must(t, h.act(Action{Op: "invite", Relay: true}))
	until(t, func() bool { return h.view().Network.Ready })
	a.Code = h.view().Network.Code
	reset()
	q = post(stable, a, 200)
	if h.act(Action{Op: "approve", ID: q.Key, Code: "no"}) == nil {
		t.Fatal("invalid approval")
	}
	reset()
	q = post(stable, a, 200)
	reset()
	post(stable, phoneRequest{Op: "pair", ID: strings.Repeat("c", 64), Code: a.Code, Name: "second"}, 200)
	must(t, h.act(Action{Op: "approve", ID: q.Key, Code: pairing.PhoneDigits(i.Pin, id, q.Key)}))
	if len(h.view().Requests) != 0 || h.view().Network.Code != "" || h.view().Peers[0].LAN {
		t.Fatal("one invitation admitted multiple devices or expanded scope")
	}
	if post(stable, phoneRequest{Op: "check", ID: id, Key: q.Key}, 200).State != "approved" {
		t.Fatal("confirmation lost")
	}
	reset()
	post(stable, a, 403)
	read(200)
	cancel()
	stable.CloseIdleConnections()
	// On restart keep the explicitly chosen server even if the distribution
	// has since changed. A disabled installation must stay disabled.
	t.Setenv("LIFEAGENT_DEFAULT_RELAY", "https://other.example.org")
	h2, e := newHub(t.Context(), dir, "Desktop", nil, dialer)
	must(t, e)
	h2.ConfigureNetwork(func(_ bool, w http.ResponseWriter, _ *http.Request) { fmt.Fprint(w, "today") })
	until(t, func() bool { v := h2.view(); return v.Address == address && v.Managed && v.Status == "中继在线" })
	if h2.view().Network.Host != "" || h2.view().Network.Code != "" {
		t.Fatal("recreated invitation or listener")
	}
	read(200)
	must(t, h2.act(Action{Op: "revoke", ID: id}))
	read(401)
	must(t, h2.act(Action{Op: "relay"}))
	if v := h2.view(); v.Managed || v.Address != "" || v.Status != "未启用中继" {
		t.Fatal("failed to disable")
	}
}

func TestRelayOnlyNodeByPasteAndCode(t *testing.T) {
	for _, managed := range []bool{true, false} {
		t.Run(fmt.Sprint("managed=", managed), func(t *testing.T) {
			var handler http.Handler = ManagedRelay()
			setup := Action{Op: "relay", UseDefault: managed}
			if !managed {
				setup.Secret = "dedicated"
				handler = Relay(setup.Secret)
			}
			address, dialer := localRelay(t, handler)
			setup.Address = address
			t.Setenv("LIFEAGENT_DEFAULT_RELAY", address)
			h, err := newHub(t.Context(), t.TempDir(), "Hub", nil, dialer)
			must(t, err)
			h.ConfigureNetwork(func(bool, http.ResponseWriter, *http.Request) {})
			must(t, h.act(setup))
			until(t, func() bool { v := h.view(); return v.Status == "中继在线" && v.Checks[2].State == "online" })
			n, err := NewNode(t.Context(), node.Config{Name: "sample-node", DataDir: t.TempDir(), Outside: node.OutsideConfig{Disabled: true}}, "/bin/true", "", "")
			must(t, err)
			defer n.Close()
			n.dial = func(ctx context.Context, addr, path, route, secret string, lan bool) (*websocket.Conn, error) {
				if lan || secret != "" {
					return nil, fmt.Errorf("unexpected private credential")
				}
				return dialer(ctx, addr, path, route, secret)
			}
			for _, paste := range []bool{false, true} {
				must(t, h.act(Action{Op: "invite", Relay: true}))
				until(t, func() bool { return h.view().Network.Ready })
				v := h.view().Network
				action := Action{Op: "pair", Code: v.Code}
				if !managed {
					action.Address, action.Relay = address, true
				}
				if paste {
					action = Action{Op: "pair", Code: v.Share}
					wrong, e := pairing.ParseRelayInvite(v.Share)
					must(t, e)
					wrong.Node = strings.Repeat("b", 64)
					raw, e := wrong.QR()
					must(t, e)
					if err = n.act(Action{Op: "pair", Code: raw}); err == nil || len(h.view().Requests) > 0 {
						t.Fatal("connected despite wrong target")
					}
				}
				h.Lock()
				h.last = time.Time{}
				h.Unlock()
				must(t, n.act(action))
				q, reverse := h.view().Requests[0], n.view().Requests[0]
				if q.LAN || !q.Limited || !q.Relay {
					t.Fatal("incorrect peer scope")
				}
				must(t, h.act(Action{Op: "approve", ID: q.Key, Code: reverse.Verify}))
				must(t, n.act(Action{Op: "confirm", ID: reverse.Key, Code: q.Verify}))
				if h.view().Network.Code != "" || len(h.view().Peers) != 1 {
					t.Fatal("invitation not consumed")
				}
				must(t, n.probe(n.selected(h.id.ID)))
				must(t, h.act(Action{Op: "revoke", ID: q.ID}))
				if n.probe(n.selected(h.id.ID)) == nil {
					t.Fatal("revoked peer reconnected")
				}
			}
		})
	}
}
func TestManagedRelayRejectsOuterCredentials(t *testing.T) {
	svc := ManagedRelay()
	for _, role := range []string{"join", "wait"} {
		for _, field := range []string{"Authorization", "Cookie", "query"} {
			r := httptest.NewRequest("GET", "/link/"+role, nil)
			r.Header.Set("X-Pair-Route", "012345678")
			if field == "query" {
				r.URL.RawQuery = "example=1"
			} else {
				r.Header.Set(field, "example")
			}
			w := httptest.NewRecorder()
			svc.ServeHTTP(w, r)
			if w.Code != http.StatusForbidden {
				t.Errorf("%s %s: got %d", role, field, w.Code)
			}
		}
	}
}

func TestManagedLimitsAndMissingDefault(t *testing.T) {
	m := managedLimits{clients: make(map[netip.Addr]*clientLimit), aliases: make(map[string]reservation)}
	r := httptest.NewRequest("GET", "/", nil)
	start := time.Now()
	for range 360 {
		release := m.acquire(r, start)
		if release == nil {
			t.Fatal("early throttle")
		}
		release()
	}
	if m.acquire(r, start) != nil || m.acquire(r, start.Add(time.Minute)) == nil {
		t.Fatal("bad throttle window")
	}
	if !m.reserve("001", "owner", start) || m.reserve("001", "other", start) || !m.reserve("001", "other", start.Add(5*time.Minute)) {
		t.Fatal("alias ownership")
	}
	t.Setenv("LIFEAGENT_DEFAULT_RELAY", "https://invalid.example.org/?private=1")
	h, e := NewHub(t.Context(), t.TempDir(), "hub", nil)
	must(t, e)
	if h.view().DefaultRelay != "" || h.act(Action{Op: "relay", UseDefault: true}) == nil || h.act(Action{Op: "invite", Relay: true}) == nil {
		t.Fatal("unconfigured service reported available")
	}
}

// Accepting a relay invitation must not inherit a checkbox from a direct
// invitation the user cancelled. Revoking the last direct peer must also
// close that listener while an unrelated relay invitation is still active.
func TestPrivateListenerScopeWithRelayInvitation(t *testing.T) {
	h, err := NewHub(t.Context(), t.TempDir(), "test", nil)
	must(t, err)
	h.data.Auto = true
	h.data.LANHost = "192.168.1.11"
	h.lan.code, h.lan.until = "001234567", time.Now().Add(time.Minute)
	q := h.limitRequest(h.request(Peer{ID: "phone", Mobile: true, Relay: true}, "12345678"))
	must(t, h.act(Action{Op: "approve", ID: q.Key, Code: q.Verify}))
	if h.hasLANPeer() || h.data.Auto || h.data.Private {
		t.Fatal("relay-only approval restored a cancelled private invitation")
	}
	h.data.Peers["direct"] = Peer{ID: "direct", LAN: true}
	h.lan.code, h.lan.until = "901234567", time.Now().Add(time.Minute)
	ln, err := net.Listen("tcp4", "127.0.0.1:0")
	must(t, err)
	defer ln.Close()
	h.lan.listener = ln
	h.lan.links = map[pairing.Path]net.Listener{pairing.LAN: ln}
	must(t, h.act(Action{Op: "revoke", ID: "direct"}))
	if h.lan.listener != nil || len(h.lan.links) > 0 || !h.relayOnly() {
		t.Fatal("revocation left private listener open or cancelled relay invitation")
	}
}

func TestPairingPageDisallowsEmbedding(t *testing.T) {
	for _, tc := range []struct {
		workbench       bool
		url, site, dest string
	}{
		{true, "/pairing?from=panel", "same-origin", "iframe"},
		{false, "/pairing?from=panel", "same-origin", "iframe"},
		{true, "/pairing", "same-origin", "iframe"},
		{true, "/pairing?from=panel", "cross-site", "iframe"},
		{true, "/pairing?from=panel", "same-origin", "document"},
	} {
		req := httptest.NewRequest("GET", tc.url, nil)
		req.Header.Set("Sec-Fetch-Site", tc.site)
		req.Header.Set("Sec-Fetch-Dest", tc.dest)
		w := httptest.NewRecorder()
		management(nil, tc.workbench)(w, req)
		if w.Code != 200 || !strings.Contains(w.Header().Get("Content-Security-Policy"), "frame-ancestors 'none';") {
			t.Errorf("%+v: %d %v", tc, w.Code, w.Header())
		}
	}
}

func TestOnlyWorkbenchOffersMobileDownloads(t *testing.T) {
	for _, workbench := range []bool{true, false} {
		w := httptest.NewRecorder()
		management(nil, workbench)(w, httptest.NewRequest(http.MethodGet, "/pairing", nil))
		if w.Code != http.StatusOK {
			t.Fatalf("GET /pairing: %d", w.Code)
		}
		for _, url := range []string{
			"https://yintamaa.github.io/moki-xiaoci/",
			"https://github.com/yintamaa/moki-xiaoci/blob/main/docs/ios.md",
		} {
			if strings.Contains(w.Body.String(), url) != workbench {
				t.Errorf("workbench=%v, expected presence of %s to match", workbench, url)
			}
		}
	}
}
