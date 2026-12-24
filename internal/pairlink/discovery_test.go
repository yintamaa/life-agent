package pairlink

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"net"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"os"
	"path/filepath"
	goruntime "runtime"
	"slices"
	"testing"
	"testing/synctest"
	"time"

	"github.com/yintamaa/life-agent/internal/node"
	"github.com/yintamaa/life-agent/pkg/pairing"
	"golang.org/x/net/dns/dnsmessage"
)

func TestDiscoveryAnnouncement(t *testing.T) {
	ap := netip.MustParseAddrPort("192.168.1.3:32163")
	one, two := pairing.NewBeacon(), pairing.NewBeacon()
	var batch dnsmessage.Message
	for i, id := range []string{one, two} {
		raw, err := announcement(id, ap, uint32(i*10), "")
		must(t, err)
		var m dnsmessage.Message
		must(t, m.Unpack(raw))
		if i == 0 {
			batch = m
		} else {
			batch.Additionals = m.Answers
		}
	}
	data, err := batch.Pack()
	must(t, err)
	seen := map[string]bool{}
	readAnnouncements(data, ap.Addr(), func(n pairing.Nearby, gone bool) {
		if n.Address != "https://"+ap.String() {
			t.Fatal("wrong address")
		}
		seen[n.ID] = gone
	})
	if len(seen) != 2 || !seen[one] || seen[two] {
		t.Fatal("withdrawal hid the next announcement")
	}
	unexpected := func(pairing.Nearby, bool) { t.Fatal("invalid announcement") }
	readAnnouncements(data, netip.MustParseAddr("100.64.1.1"), unexpected)
	readAnnouncements(data[:20], ap.Addr(), unexpected)
}

func TestDiscoveryRequiresCodeAndApproval(t *testing.T) {
	h, err := NewHub(t.Context(), t.TempDir(), "test", nil)
	must(t, err)
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	must(t, err)
	defer ln.Close()
	h.lan.links = map[pairing.Path]net.Listener{pairing.LAN: ln}
	h.lan.listener = ln
	h.lan.code = "G008B03NQK8N"
	h.lan.until = time.Now().Add(time.Minute)
	h.lan.lastUse = map[string]usage{}
	h.lan.app = func(_ bool, w http.ResponseWriter, r *http.Request) { w.WriteHeader(200) }
	var marker string
	show := func() {
		marker = pairing.NewBeacon()
		h.lan.beacon = &publication{id: marker, cancel: func() {}, address: h.routes().LAN}
	}
	request := func(op, id string, via pairing.Path, want int) phoneReply {
		t.Helper()
		h.last = time.Time{}
		body, _ := json.Marshal(phoneRequest{Op: op, Name: "phone", Code: id, ID: fmt.Sprintf("%x", sha256.Sum256([]byte("test-only")))})
		r := httptest.NewRequest("POST", "/link/phone", bytes.NewReader(body))
		r = r.WithContext(context.WithValue(r.Context(), transportKey{}, via))
		w := httptest.NewRecorder()
		h.enroll(w, r)
		if w.Code != want {
			t.Fatalf("%s %s: want %d got %d", op, via, want, w.Code)
		}
		var out phoneReply
		if want == 200 {
			must(t, json.Unmarshal(w.Body.Bytes(), &out))
		}
		return out
	}
	request("nearby", pairing.NewBeacon(), pairing.LAN, 403)
	show()
	request("pair", marker, pairing.LAN, 403)
	request("nearby", h.lan.code, pairing.LAN, 403)
	request("nearby", marker, pairing.Relay, 403)
	request("nearby", marker, pairing.Tailscale, 403)
	request("nearby", marker, pairing.LAN, 403)
	if err := h.authorize(nil, &pairing.Channel{}, hello{Op: "nearby", Code: marker, Name: "node"}, lanTransport); err == nil {
		t.Fatal("public marker authorized a node")
	}
	if len(h.pending) != 0 {
		t.Fatal("public marker created a request")
	}
	code := h.lan.code
	q := request("pair", code, pairing.LAN, 200)
	if q.State != "pending" || len(h.data.Peers) != 0 || h.lan.beacon == nil || !h.pending[q.Key].Limited {
		t.Fatal("unexpected enrollment")
	}
	must(t, h.act(Action{Op: "deny", ID: q.Key}))
	q = request("pair", code, pairing.LAN, 200)
	if h.act(Action{Op: "approve", ID: q.Key, Code: "wrong"}) == nil || len(h.data.Peers) != 0 {
		t.Fatal("missing number check")
	}
	q = request("pair", code, pairing.LAN, 200)
	id := h.pending[q.Key].ID
	must(t, h.act(Action{Op: "approve", ID: q.Key, Code: h.pending[q.Key].Verify}))
	if len(h.data.Peers) != 1 || h.data.Peers[id].Manage || h.lan.code != "" {
		t.Fatal("unexpected permissions")
	}
	request("pair", code, pairing.LAN, 403)
	h.markUse(id, pairing.LAN, true)
	h.markUse(id, pairing.Tailscale, false)
	p := h.view().Peers[0]
	if p.Path != pairing.LAN || !slices.Equal(p.Verified, []pairing.Path{pairing.LAN, pairing.Tailscale}) {
		t.Fatal("phone checks confused with active route")
	}
}

func discoveryTestLAN(t *testing.T) string {
	t.Helper()
	if os.Getenv("MOKI_DISCOVERY_TEST") != "1" {
		t.Skip("requires a private LAN and temporary advertisements")
	}
	lan := localLANs()
	for _, ip := range privateIPs() {
		if lan[netip.MustParseAddr(ip)] != nil {
			return ip
		}
	}
	t.Fatal("MOKI_DISCOVERY_TEST requires an active multicast LAN")
	return ""
}

func TestDiscoverAndJoinOnLAN(t *testing.T) {
	ip := discoveryTestLAN(t)
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	h, err := NewHub(ctx, t.TempDir(), "test", nil)
	must(t, err)
	h.ConfigureNetwork(func(bool, http.ResponseWriter, *http.Request) {})
	n, err := NewNode(ctx, node.Config{Name: "trial", DataDir: t.TempDir(), Outside: node.OutsideConfig{Disabled: true}}, "/bin/true", "", "")
	must(t, err)
	defer n.Close()
	must(t, n.act(Action{Op: "browse"}))
	until(t, func() bool { return h.view().Network.Beacon != "" })
	if h.view().Network.Code != "" {
		t.Fatal("discovery created an invitation")
	}
	defer h.act(Action{Op: "cancel-invite"})
	// Keep one visible node page through multiple withdrawals and retries.
	// A lost subscription can go unnoticed when only the first invite is tested.
	var row pairing.Nearby
	for attempt := range 4 {
		if attempt > 0 {
			must(t, h.act(Action{Op: "hide-nearby"}))
			until(t, func() bool {
				must(t, n.act(Action{Op: "browse"}))
				return !slices.Contains(n.view().Nearby, row)
			})
			must(t, h.act(Action{Op: "show-nearby"}))
		}
		marker := h.view().Network.Beacon
		if marker == "" {
			t.Fatal("missing marker")
		}
		until(t, func() bool {
			must(t, n.act(Action{Op: "browse"}))
			if h.view().Network.DiscoveryFailed {
				t.Fatal("publication failed")
			}
			for _, v := range n.view().Nearby {
				if v.Label == marker {
					row = v
					return true
				}
			}
			return false
		})
	}
	must(t, h.act(Action{Op: "invite", Address: ip}))
	code := h.view().Network.Code
	if n.act(Action{Op: "pair", ID: row.ID, Target: "https://127.0.0.1:32160", Code: code}) == nil {
		t.Fatal("address substitution")
	}
	if n.act(Action{Op: "nearby", ID: row.ID, Address: row.Address}) == nil || len(h.view().Requests) != 0 {
		t.Fatal("legacy marker request")
	}
	must(t, n.act(Action{Op: "pair", ID: row.ID, Target: row.Address, Code: code}))
	if len(h.view().Peers) != 0 || h.view().Network.Beacon != row.Label {
		t.Fatal("auto approval or lost beacon")
	}
	req := h.view().Requests[0]
	other := n.view().Requests[0]
	must(t, h.act(Action{Op: "approve", ID: req.Key, Code: other.Verify}))
	must(t, n.act(Action{Op: "confirm", ID: other.Key, Code: req.Verify}))
	if len(n.view().Peers) != 1 || n.view().Active != "" {
		t.Fatal("saved pairing should not switch the node")
	}
	if v := h.view(); v.Network.Code != "" || v.Network.Beacon != row.Label {
		t.Fatal("pairing should consume the code and retain the LAN announcement")
	}
}

func TestUpgradeKeepsPendingPairingAndHidesOwnHub(t *testing.T) {
	h, err := NewHub(t.Context(), t.TempDir(), "desktop", nil)
	must(t, err)
	h.lan.code, h.lan.until = "temporary", time.Now().Add(time.Minute)
	if err := h.PrepareUpgrade(); err == nil {
		t.Fatal("dropped live invite")
	}
	first, second := pairing.NewBeacon(), pairing.NewBeacon()
	h.lan.beacon = &publication{id: first, cancel: func() {}}
	n, err := NewNode(t.Context(), node.Config{DataDir: t.TempDir(), Name: "remote"}, "/bin/true", "", "")
	must(t, err)
	defer n.Close()
	n.browser = &browser{list: pairing.NearbyList{}, cancel: func() {}}
	for _, id := range []string{first, second} {
		v, ok := pairing.Candidate(id, netip.MustParseAddrPort("192.168.1.6:32163"), pairing.LAN)
		if !ok {
			t.Fatal("invalid test fixture")
		}
		n.observe(n.browser, v, false)
	}
	r := httptest.NewRequest("GET", "/api/this-node", nil)
	r.Header.Set("X-Lifeagent-Admin", "1")
	h.SetLocalBeacon(r)
	w := httptest.NewRecorder()
	n.Panel()(w, r)
	var v View
	must(t, json.NewDecoder(w.Body).Decode(&v))
	if len(v.Nearby) != 1 || v.Nearby[0].ID != second {
		t.Fatal("own beacon or missing other Hub", v.Nearby)
	}
	h.hide()
	h.lan.code = ""
	q := h.request(Peer{Name: "test"}, "123456789012")
	if err := h.PrepareUpgrade(); err == nil {
		t.Fatal("dropped pending confirmation")
	}
	delete(h.pending, q.Key)
	must(t, h.PrepareUpgrade())
	if err := h.act(Action{Op: "invite"}); err != errUpdating {
		t.Fatal("accepted invite during drain")
	}
}

// Exercise the real UDP receiver on the local Tailscale interface. No
// other device is contacted and no discovery invitation is opened.
func TestDiscoveryOnTailscaleInterface(t *testing.T) {
	if os.Getenv("MOKI_DISCOVERY_TEST") != "1" {
		t.Skip("requires Tailscale")
	}
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	ip, err := netip.ParseAddr(tailscaleIP(ctx, privateIPs()))
	if err != nil {
		t.Skip("no active Tailscale IPv4")
	}
	conn, err := net.ListenUDP("udp4", net.UDPAddrFromAddrPort(netip.AddrPortFrom(ip, 0)))
	must(t, err)
	defer conn.Close()
	n, err := NewNode(ctx, node.Config{Name: "trial", DataDir: t.TempDir(), Outside: node.OutsideConfig{Disabled: true}}, "/bin/true", "", "")
	must(t, err)
	defer n.Close()
	for _, op := range []string{"browse", "rescan", "rescan"} {
		must(t, n.act(Action{Op: op}))
		hint, ok := pairing.Candidate(pairing.NewBeacon(), netip.AddrPortFrom(ip, 32160), pairing.Tailscale)
		if !ok {
			t.Fatal("invalid local candidate")
		}
		for end := time.Now().Add(5 * time.Second); !slices.Contains(n.view().Nearby, hint); {
			if time.Now().After(end) {
				t.Fatalf("no announcement after %s", op)
			}
			_, err = conn.WriteToUDPAddrPort([]byte(hint.Datagram()), netip.AddrPortFrom(ip, pairing.BeaconPort))
			must(t, err)
			time.Sleep(200 * time.Millisecond)
		}
	}
}

// A late browser often receives all Bonjour services in a single batch.
// It must be possible to select either one, regardless of arrival order.
func TestDiscoverMultipleHubs(t *testing.T) {
	ip := discoveryTestLAN(t)
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	var hubs []*Hub
	for _, name := range []string{"first", "second"} {
		h, err := NewHub(ctx, t.TempDir(), name, nil)
		must(t, err)
		h.ConfigureNetwork(func(bool, http.ResponseWriter, *http.Request) {})
		until(t, func() bool { return h.view().Network.Beacon != "" })
		if h.view().Network.Code != "" {
			t.Fatal("discovery created an invitation")
		}
		defer h.act(Action{Op: "cancel-invite"})
		hubs = append(hubs, h)
	}
	first, second := hubs[0].view().Network.Beacon, hubs[1].view().Network.Beacon
	n, err := NewNode(ctx, node.Config{Name: "trial", DataDir: t.TempDir(), Outside: node.OutsideConfig{Disabled: true}}, "/bin/true", "", "")
	must(t, err)
	defer n.Close()
	var target pairing.Nearby
	for _, op := range []string{"browse", "rescan"} {
		must(t, n.act(Action{Op: op}))
		until(t, func() bool {
			var sawFirst, sawSecond bool
			for _, row := range n.view().Nearby {
				switch row.Label {
				case first:
					sawFirst = true
				case second:
					sawSecond = true
					target = row
				}
			}
			return sawFirst && sawSecond
		})
	}
	for i, h := range hubs {
		must(t, h.act(Action{Op: "invite", Address: ip}))
		if h.view().Network.Beacon != []string{first, second}[i] {
			t.Fatal("code changed locator")
		}
	}
	pair := func(code string) error {
		return n.act(Action{Op: "pair", ID: target.ID, Target: target.Address, Code: code})
	}
	for _, wrong := range []string{"", target.ID, "123456789", hubs[0].view().Network.Code} {
		if pair(wrong) == nil {
			t.Fatal("wrong invitation accepted")
		}
	}
	if len(hubs[0].view().Requests)+len(hubs[1].view().Requests) != 0 {
		t.Fatal("wrong target received an application")
	}
	must(t, pair(hubs[1].view().Network.Code))
	if len(hubs[0].view().Requests) != 0 || len(hubs[1].view().Requests) != 1 || len(hubs[1].view().Peers) != 0 {
		t.Fatal("request must reach the selected Hub only and still require approval")
	}
}

func TestDiscoveryOutlivesDirectCode(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		h := &Hub{state: &state{data: book{Auto: true}}}
		lan, stopLAN := context.WithCancel(t.Context())
		defer stopLAN()
		tail, stopTail := context.WithCancel(t.Context())
		defer stopTail()
		h.lan.beacon = &publication{id: pairing.NewBeacon(), cancel: stopLAN}
		h.lan.tailBeacon = &publication{id: pairing.NewBeacon(), cancel: stopTail}
		h.lan.shareTail = true
		h.lan.code = "H230173NQK8N"
		marker, code := h.lan.beacon, h.lan.code
		h.expireInvite(code)
		time.Sleep(3*time.Minute + time.Second)
		synctest.Wait()
		if h.validInvite(code) || h.lan.code != "" || h.lan.tailBeacon != nil || tail.Err() == nil {
			t.Fatal("expired invitation or temporary VPN announcement still active")
		}
		if !h.lan.standby || h.lan.beacon != marker || lan.Err() != nil || h.hasLANPeer() {
			t.Fatal("expiry must retain the LAN locator without granting access")
		}
	})
}

func TestDiscoveryResumesAfterNetworkLossDuringInvite(t *testing.T) {
	h, err := NewHub(t.Context(), t.TempDir(), "test", nil)
	must(t, err)
	h.data.Auto = true
	h.lan.code, h.lan.until = "G008803NQK8N", time.Now().Add(time.Minute)
	h.endInvite()
	if !h.directEnabled() || !h.lan.standby || h.lan.code != "" || h.lan.beacon != nil || h.hasLANPeer() {
		t.Fatal("must wait for a LAN to return without a code or a grant")
	}
}

func TestDiscoveryOptOutPersists(t *testing.T) {
	dir := t.TempDir()
	h, err := NewHub(t.Context(), dir, "test", nil)
	must(t, err)
	if h.data.Hidden {
		t.Fatal("fresh Hub default hidden")
	}
	must(t, h.act(Action{Op: "hide-nearby"}))
	reopened, err := NewHub(t.Context(), dir, "test", nil)
	must(t, err)
	if !reopened.data.Hidden {
		t.Fatal("lost opt-out")
	}
	must(t, reopened.act(Action{Op: "show-nearby"}))
	if reopened.data.Hidden || reopened.lan.code != "" || len(reopened.lan.links) > 0 {
		t.Fatal("unhiding changed network or invitation")
	}
}

// Run the same isolated status fixture on Windows and Unix. Never invoke
// or modify the computer's real Tailscale client during this test.
func TestMain(m *testing.M) {
	if os.Getenv("MOKI_TEST_TAILSCALE") == "status" {
		if len(os.Args) != 3 || os.Args[1] != "status" || os.Args[2] != "--json" {
			os.Exit(1)
		}
		fmt.Println(`{"BackendState":"Running","Self":{"Online":true,"UserID":17,"TailscaleIPs":["100.64.10.2"]}}`)
		return
	}
	os.Exit(m.Run())
}

func TestTailVisibilityPersistsWithoutExtendingInvitations(t *testing.T) {
	// A local status fixture avoids making a network request or changing a
	// real account. A registered fake publication records its lifetime.
	dir := t.TempDir()
	const ip = "100.64.10.2"
	exe, err := os.Executable()
	must(t, err)
	bin := "tailscale"
	if goruntime.GOOS == "windows" {
		bin += ".exe"
	}
	must(t, os.Link(exe, filepath.Join(dir, bin)))
	t.Setenv("MOKI_TEST_TAILSCALE", "status")
	t.Setenv("GORACE", "atexit_sleep_ms=0")
	t.Setenv("PATH", dir)
	h, err := NewHub(t.Context(), dir, "test", nil)
	must(t, err)
	h.lan.app = func(bool, http.ResponseWriter, *http.Request) {}
	h.lan.tail = ip
	enable := Action{Op: "show-tail", Address: ip}
	if h.act(enable) == nil || h.data.TailAccount != 0 || len(h.lan.links) != 0 {
		t.Fatal("visibility may not start a listener")
	}
	h.data.Auto = true
	h.lan.standby = true
	ln := advertisedListener{nil, &net.TCPAddr{IP: net.ParseIP(ip), Port: 32160}}
	h.lan.links = map[pairing.Path]net.Listener{pairing.Tailscale: ln}
	h.syncDiscovery()
	if h.lan.tailBeacon != nil || h.view().Network.TailVisible {
		t.Fatal("VPN opt-in required")
	}
	if h.act(Action{Op: "show-tail", Address: "100.64.10.3"}) == nil {
		t.Fatal("accepted another source address")
	}
	watch := func(h *Hub) context.Context {
		ctx, stop := context.WithCancel(t.Context())
		t.Cleanup(stop)
		h.lan.tailBeacon = &publication{id: pairing.NewBeacon(), address: h.routes().Tailscale, account: 17, cancel: stop}
		return ctx
	}
	live := watch(h)
	must(t, h.act(enable))
	n := h.view().Network
	if !n.TailVisible || !n.TailAvailable || n.TailBeacon == "" || n.Ready || n.Code != "" || h.data.TailAccount != 17 || len(h.data.Peers) != 0 || len(h.pending) != 0 || live.Err() != nil {
		t.Fatal("visibility and invitations were conflated")
	}
	h.lan.code = "H230173NQK8N"
	h.lan.until = time.Now().Add(time.Minute)
	must(t, h.act(Action{Op: "cancel-invite"}))
	if h.lan.code != "" || h.view().Network.TailBeacon != n.TailBeacon || live.Err() != nil {
		t.Fatal("cancelling an invitation changed the persistent label")
	}
	h.hide()
	reopened, err := NewHub(t.Context(), dir, "test", nil)
	must(t, err)
	if reopened.data.TailAccount != 17 || !reopened.data.Auto || len(reopened.data.Peers) != 0 || reopened.lan.code != "" {
		t.Fatal("lost visibility preference or silently paired")
	}
	reopened.lan.tail = ip
	reopened.lan.links = h.lan.links
	live = watch(reopened)
	reopened.syncDiscovery()
	if live.Err() != nil {
		t.Fatal("did not resume on the original route")
	}
	reopened.lan.tail = ""
	reopened.syncDiscovery()
	if live.Err() == nil || reopened.data.TailAccount != 17 {
		t.Fatal("disconnect must pause, not forget")
	}
	reopened.lan.tail = ip
	live = watch(reopened)
	reopened.lan.code = "H230173NQK8N"
	reopened.lan.until = time.Now().Add(time.Minute)
	must(t, reopened.act(Action{Op: "hide-tail"}))
	if live.Err() == nil || reopened.lan.tailBeacon != nil || !reopened.validInvite("H230173NQK8N") || reopened.data.Hidden || reopened.data.TailAccount != 0 {
		t.Fatal("disabling account visibility changed other discovery or cancelled the code")
	}
	live = watch(reopened)
	must(t, reopened.act(enable))
	must(t, reopened.act(Action{Op: "hide-nearby"}))
	if live.Err() == nil || reopened.data.TailAccount != 0 || reopened.lan.tailBeacon != nil || reopened.act(enable) == nil {
		t.Fatal("global hide did not win")
	}
	must(t, reopened.act(Action{Op: "show-nearby"}))
	if reopened.lan.tailBeacon != nil {
		t.Fatal("showing on LAN re-enabled Tailscale")
	}
	closed, err := NewHub(t.Context(), dir, "test", nil)
	must(t, err)
	if closed.data.TailAccount != 0 {
		t.Fatal("lost opt-out on restart")
	}
}
