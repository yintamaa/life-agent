package pairlink

import (
	"bytes"
	"context"
	"crypto/sha256"
	"crypto/tls"
	"crypto/x509"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	goruntime "runtime"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/yintamaa/life-agent/pkg/pairing"
)

func TestTailscaleDetectionOnlyAcceptsLocalAddress(t *testing.T) {
	const local = "100.127.255.248"
	ips := []string{local, "192.168.1.20"}
	for _, tc := range []struct{ input, want string }{
		{local, local}, {local + "\n", local},
		{"100.127.255.249", ""}, {"192.168.1.20", ""},
		{local + "\n100.127.255.249", ""}, {"", ""},
	} {
		if got := verifiedTailscaleIP(ips, tc.input); got != tc.want {
			t.Errorf("verifiedTailscaleIP(%q) = %q, want %q", tc.input, got, tc.want)
		}
	}
}

func TestTailscaleCommandWithoutTerminal(t *testing.T) {
	t.Setenv("PATH", t.TempDir())
	t.Setenv("TAILSCALE_BE_CLI", "0")
	cmd := tailscaleCommand(t.Context())
	if !slices.Equal(cmd.Args[1:], []string{"ip", "-4"}) {
		t.Fatalf("unexpected Tailscale command %q", cmd.Args)
	}
	if goruntime.GOOS == "darwin" {
		if cmd.Path != "/Applications/Tailscale.app/Contents/MacOS/Tailscale" {
			t.Errorf("unexpected fallback path %q", cmd.Path)
		}
		env := cmd.Environ()
		if !slices.Contains(env, "TAILSCALE_BE_CLI=1") || slices.Contains(env, "TAILSCALE_BE_CLI=0") {
			t.Error("Finder-launched Hub did not enable CLI mode")
		}
	}
}

// Exercise both TLS layers without opening a LAN port or installing a root.
func relayPhoneClient(t *testing.T, addr, route, pin string) *http.Client {
	return relayPhoneWith(t, dial, addr, route, pin)
}

func relayPhoneWith(t *testing.T, connect relayDialer, addr, route, pin string) *http.Client {
	t.Helper()
	tr := &http.Transport{}
	tr.DialTLSContext = func(ctx context.Context, network, target string) (net.Conn, error) {
		ws, err := connect(ctx, addr, "/link/join", route, "")
		if err != nil {
			return nil, err
		}
		c := tls.Client(wrap(ws), &tls.Config{MinVersion: tls.VersionTLS12, InsecureSkipVerify: true, VerifyConnection: func(s tls.ConnectionState) error {
			if len(s.PeerCertificates) != 1 {
				return errors.New("unexpected certificate chain")
			}
			leaf := s.PeerCertificates[0]
			if fmt.Sprintf("%x", sha256.Sum256(leaf.RawSubjectPublicKeyInfo)) != pin {
				return errors.New("wrong phone pin")
			}
			roots := x509.NewCertPool()
			roots.AddCert(leaf)
			_, err := leaf.Verify(x509.VerifyOptions{Roots: roots, DNSName: "127.0.0.1"})
			return err
		}})
		if err := c.HandshakeContext(ctx); err != nil {
			ws.Close()
			return nil, err
		}
		return c, nil
	}
	t.Cleanup(tr.CloseIdleConnections)
	return &http.Client{Transport: tr, Timeout: 6 * time.Second}
}

func TestPhoneOverRelay(t *testing.T) {
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	server := httptest.NewServer(Relay("registration"))
	defer server.Close()
	h, err := NewHub(ctx, t.TempDir(), "Phone Hub", nil)
	must(t, err)
	cancelled := make(chan struct{})
	h.ConfigureNetwork(func(manage bool, w http.ResponseWriter, r *http.Request) {
		if manage || r.Header.Get("Authorization") != "" {
			t.Error("bad phone grant")
		}
		if r.URL.Path == "/api/events" {
			w.Header().Set("Content-Type", "text/event-stream")
			fmt.Fprint(w, "event: hello\n\n")
			w.(http.Flusher).Flush()
			<-r.Context().Done()
			close(cancelled)
			return
		}
		fmt.Fprint(w, "paired")
	})
	must(t, h.act(Action{Op: "relay", Address: server.URL, Secret: "registration"}))
	code := h.view().Code
	h.Lock()
	pin := h.lan.pin
	h.Unlock()
	route := pairing.PhoneRoute(code)
	until(t, func() bool { h.Lock(); defer h.Unlock(); return h.ready[pin] && h.ready[route] })
	bad := relayPhoneClient(t, server.URL, pin, strings.Repeat("f", 64))
	if res, e := bad.Get("https://127.0.0.1/link/health"); e == nil {
		res.Body.Close()
		t.Fatal("accepted wrong identity")
	}
	pc := relayPhoneClient(t, server.URL, route, pin)
	do := func(cl *http.Client, path, token string, body any, want int) []byte {
		t.Helper()
		req, _ := http.NewRequest("GET", "https://127.0.0.1"+path, nil)
		if body != nil {
			b, _ := json.Marshal(body)
			req, _ = http.NewRequest("POST", req.URL.String(), bytes.NewReader(b))
		}
		if token != "" {
			req.Header.Set("Authorization", "Bearer "+token)
		}
		req.Header.Set("User-Agent", "LifeAgentIOS/test")
		res, e := cl.Do(req)
		must(t, e)
		defer res.Body.Close()
		b, e := io.ReadAll(res.Body)
		must(t, e)
		if res.StatusCode != want {
			t.Fatalf("%s = %d, want %d (%q)", path, res.StatusCode, want, b)
		}
		return b
	}
	for _, path := range []string{"/api/node", "/pairing", "/api/pairing", "/api/this-node", "/link/direct"} {
		do(pc, path, "", nil, 404)
	}
	do(pc, "/api/tasks", "", nil, 401)
	const token = "test-credential"
	id := fmt.Sprintf("%x", sha256.Sum256([]byte(token)))
	pair := phoneRequest{Op: "pair", Code: code, ID: id, Name: "test"}
	var reply phoneReply
	must(t, json.Unmarshal(do(pc, "/link/phone", "", pair, 200), &reply))
	if reply.State != "pending" {
		t.Fatal(reply.State)
	}
	must(t, h.act(Action{Op: "approve", ID: reply.Key, Code: pairing.PhoneDigits(pin, id, reply.Key)}))
	must(t, json.Unmarshal(do(pc, "/link/phone", "", phoneRequest{Op: "check", Key: reply.Key, ID: id}, 200), &reply))
	if reply.State != "approved" {
		t.Fatal(reply.State)
	}
	stable := relayPhoneClient(t, server.URL, pin, pin)
	if string(do(stable, "/api/tasks", token, nil, 200)) != "paired" {
		t.Fatal("missing workbench")
	}
	do(stable, "/link/routes", token, nil, 200)
	do(stable, "/link/routes", "wrong", nil, 401)
	peer := h.view().Peers[0]
	if peer.Path != pairing.Relay || !peer.Online || peer.Platform != "iOS" {
		t.Fatalf("bad status: %+v", peer)
	}
	request, _ := http.NewRequest("GET", "https://127.0.0.1/api/events", nil)
	request.Header.Set("Authorization", "Bearer "+token)
	res, e := stable.Do(request)
	must(t, e)
	defer res.Body.Close()
	if res.StatusCode != 200 {
		t.Fatal(res.StatusCode)
	}
	must(t, h.act(Action{Op: "revoke", ID: id}))
	select {
	case <-cancelled:
	case <-time.After(2 * time.Second):
		t.Fatal("leaked event stream")
	}
	do(stable, "/api/tasks", token, nil, 401)
	must(t, h.act(Action{Op: "relay"}))
	if len(h.view().Peers) != 0 || h.view().Status != "未启用中继" {
		t.Fatal("stale state")
	}
}

func TestMobileInvitationScopeAndStatusPrivacy(t *testing.T) {
	h, err := NewHub(t.Context(), t.TempDir(), "test", nil)
	must(t, err)
	h.lan.pin = strings.Repeat("d", 64)
	h.lan.code = "G008B03NQK8N"
	h.lan.until = time.Now().Add(time.Minute)
	h.lan.qr = "original"
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	must(t, err)
	defer ln.Close()
	h.lan.links = map[pairing.Path]net.Listener{
		pairing.LAN: advertisedListener{ln, &net.TCPAddr{IP: net.ParseIP("192.168.1.11"), Port: 32160}},
	}
	h.lan.app = func(bool, http.ResponseWriter, *http.Request) {}
	h.updateQR()
	if h.lan.qr != "original" || h.lan.legacyQR != "" {
		t.Fatal("single path broke legacy QR")
	}
	h.data.Address = "https://relay.example.org"
	h.updateQR()
	if h.lan.legacyQR != "original" || h.lan.qr == "original" {
		t.Fatal("missing multi-path QR")
	}
	// A static lookup code cannot replace the one-time private invitation.
	draw := func(path pairing.Path, code string) int {
		r := phoneRequest{Op: "pair", ID: strings.Repeat("c", 64), Code: code, Name: "test"}
		buf, _ := json.Marshal(r)
		w := httptest.NewRecorder()
		h.last = time.Time{}
		h.phoneRequest(w, httptest.NewRequest("POST", "/link/phone", bytes.NewReader(buf)), path)
		return w.Code
	}
	if draw(pairing.LAN, h.data.Code) != 403 || draw(pairing.Tailscale, h.data.Code) != 403 {
		t.Fatal("accepted a permanent code on a private address")
	}
	if draw(pairing.Relay, h.lan.code) != 200 {
		t.Fatal("QR invite failed over relay")
	}
	req := h.view().Requests[0]
	if !req.LAN || !req.Relay || !req.Mobile || req.Verify != "" {
		t.Fatal("incorrect invitation scope")
	}
	h.clearInvite()
	if len(h.view().Requests) != 0 {
		t.Fatal("cancelled QR remains redeemable")
	}
	if draw(pairing.Relay, h.data.Code) != 200 {
		t.Fatal("manual relay enrollment failed")
	}
	h.problems[pairing.PhoneRoute(h.data.Code)] = "internal diagnostic"
	if got := h.view().Status; got != "internal diagnostic" {
		t.Fatal("ignored phone registration failure", got)
	}
	raw, _ := json.Marshal(h.ConnectionChecks())
	for _, hidden := range []string{h.data.Code, h.lan.pin, "internal diagnostic", "192.168.", "relay.example", "Key", "Note"} {
		if strings.Contains(string(raw), hidden) {
			t.Fatal("unexpected fields in remote summary")
		}
	}
	h.data.Address = "http://127.0.0.1:8888"
	if c := h.hubChecks("中继在线")[2]; c.State != "offline" || !strings.Contains(c.Note, "HTTPS") {
		t.Fatal("loopback node test address advertised to phones", c)
	}
}

func TestLegacyListenerDoesNotExpandDuringUpgrade(t *testing.T) {
	h, err := NewHub(t.Context(), t.TempDir(), "test", nil)
	must(t, err)
	h.data.LANHost = "192.168.1.11"
	h.lan.tail = "100.64.0.1"
	h.data.Peers["saved"] = Peer{LAN: true, Mobile: true}
	// Only the extra address is present. Never bind it without opting in.
	h.reconcile([]string{"100.64.0.1"})
	if h.lan.listener != nil || len(h.lan.links) != 0 || h.data.Auto || h.lan.problem == "" {
		t.Fatal("expanded the original binding")
	}
	if err := h.act(Action{Op: "paths", Address: "203.0.113.1"}); err == nil {
		t.Fatal("accepted a non-local public address")
	}
}

func TestLegacyPhoneLearnsRoutesWithoutReplacingAuthorization(t *testing.T) {
	dir := t.TempDir()
	original, err := NewHub(t.Context(), dir, "old", nil)
	must(t, err)
	must(t, original.ensureKey())
	const token = "legacy-test"
	id := fmt.Sprintf("%x", sha256.Sum256([]byte(token)))
	// Persist only the old fields. No new listener should be needed to
	// decode the saved phone or verify the request on its original path.
	legacy, err := json.Marshal(map[string]any{
		"LANHost": "192.168.1.11", "LANPort": 32160, "LANKey": original.data.LANKey,
		"Seed": original.data.Seed, "Code": original.data.Code,
		"Peers": map[string]any{id: map[string]any{
			"ID": id, "Name": "phone", "LAN": true, "Mobile": true, "Manage": true,
		}},
	})
	must(t, err)
	must(t, os.WriteFile(original.file, legacy, 0600))
	h, err := NewHub(t.Context(), dir, "new", nil)
	must(t, err)
	must(t, h.ensureKey())
	if h.lan.pin != original.lan.pin || h.id.ID != original.id.ID || h.data.Auto || !h.hasLANPeer() {
		t.Fatal("upgrade changed identity or listener policy")
	}
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	must(t, err)
	defer ln.Close()
	h.lan.links = map[pairing.Path]net.Listener{
		pairing.LAN: advertisedListener{ln, &net.TCPAddr{IP: net.ParseIP("192.168.1.11"), Port: 32160}},
	}
	h.lan.requests = make(map[string]map[*http.Request]context.CancelFunc)
	h.lan.app = func(manager bool, w http.ResponseWriter, r *http.Request) {
		if !manager || r.Header.Get("Authorization") != "" {
			t.Fatal("lost permission or leaked device credential")
		}
		w.WriteHeader(204)
	}
	get := func(path string, status int) []byte {
		t.Helper()
		req := httptest.NewRequest("GET", path, nil)
		req.Header.Set("Authorization", "Bearer "+token)
		w := httptest.NewRecorder()
		h.phoneRequest(w, req, pairing.LAN)
		if w.Code != status {
			t.Fatalf("%s: got %d, want %d", path, w.Code, status)
		}
		return w.Body.Bytes()
	}
	get("/api/device/info", 204)
	h.lan.links[pairing.Tailscale] = advertisedListener{ln, &net.TCPAddr{IP: net.ParseIP("100.64.0.3"), Port: 32160}}
	h.data.Address = "https://relay.example.org"
	var routes pairing.Routes
	must(t, json.Unmarshal(get("/link/routes", 200), &routes))
	if routes != h.routes() || !routes.Valid() || routes.LAN == "" || routes.Tailscale == "" || routes.Relay == "" {
		t.Fatal("could not learn all three paths")
	}
	must(t, h.act(Action{Op: "revoke", ID: id}))
	get("/link/routes", 401)
	get("/api/device/info", 401)
}

func TestStartupWithoutPeers(t *testing.T) {
	for _, tc := range []struct {
		name, host string
		auto, want bool
	}{
		{"fresh", "", false, true},
		{"automatic", "192.168.1.11", true, true},
		{"single", "192.168.1.11", false, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			h, err := NewHub(t.Context(), t.TempDir(), "startup", nil)
			must(t, err)
			h.data.Auto, h.data.LANHost = tc.auto, tc.host
			h.ConfigureNetwork(func(bool, http.ResponseWriter, *http.Request) {})
			h.Lock()
			if h.directEnabled() != tc.want || h.lan.code != "" || (!tc.want && h.lan.beacon != nil) || h.hasLANPeer() {
				t.Error("incorrect startup policy")
			}
			h.Unlock()
			if !tc.want || len(privateIPs()) == 0 {
				return
			}
			until(t, func() bool {
				for _, c := range h.view().Checks {
					if c.State == "online" {
						return true
					}
				}
				return false
			})
			must(t, h.act(Action{Op: "invite", Address: privateIPs()[0]}))
			must(t, h.act(Action{Op: "cancel-invite"}))
			h.Lock()
			defer h.Unlock()
			if h.lan.code != "" || h.hasLANPeer() || len(h.pending) != 0 {
				t.Error("cancel left an invitation or grant")
			}
			if h.lan.links[pairing.LAN] != nil && (!h.lan.standby || h.lan.beacon == nil) {
				t.Error("cancel did not restore discovery")
			}
		})
	}
}
