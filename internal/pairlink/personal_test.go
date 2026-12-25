package pairlink

import (
	"bytes"
	"context"
	"crypto/sha256"
	"crypto/tls"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"path/filepath"
	"slices"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/gorilla/websocket"
	"github.com/yintamaa/life-agent/internal/node"
	"github.com/yintamaa/life-agent/pkg/pairing"
)

// Exercise real TLS, WebSocket, mutual TLS, the authenticated probe and
// persistence over loopback. Only the two interfaces and local daemon
// responses are substituted. Test cases can independently lose ownership.
type testTailConn struct {
	net.Conn
	from, to net.Addr
}

func (c testTailConn) LocalAddr() net.Addr  { return c.from }
func (c testTailConn) RemoteAddr() net.Addr { return c.to }

type testTailListener struct {
	net.Listener
	from, to net.Addr
}

func (l testTailListener) Addr() net.Addr { return l.from }
func (l testTailListener) Accept() (net.Conn, error) {
	c, err := l.Listener.Accept()
	if err != nil {
		return nil, err
	}
	return testTailConn{c, l.from, l.to}, nil
}

type personalFixture struct {
	h         *Hub
	n         *Node
	row       pairing.Nearby
	from, to  *net.TCPAddr
	phone     *http.Client
	otherUser atomic.Bool
}

func newPersonalFixture(t *testing.T) *personalFixture {
	t.Helper()
	ctx := t.Context()
	h, err := NewHub(ctx, t.TempDir(), "desk", nil)
	must(t, err)
	cfg := node.Config{Name: "client", DataDir: t.TempDir(), Outside: node.OutsideConfig{Disabled: true}}
	n, err := NewNode(ctx, cfg, "/bin/true", "", "")
	must(t, err)
	t.Cleanup(n.Close)
	ap := netip.MustParseAddrPort("100.64.1.2:32160")
	row, _ := pairing.Candidate(pairing.NewBeacon(), ap, pairing.Tailscale)
	must(t, h.ensureKey())
	row.Pin = h.lan.pin
	f := &personalFixture{h: h, n: n, row: row, from: net.TCPAddrFromAddrPort(ap), to: net.TCPAddrFromAddrPort(netip.MustParseAddrPort("100.64.1.3:55678"))}
	s := httptest.NewUnstartedServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { h.phoneRequest(w, r, pairing.Tailscale) }))
	realAddr := s.Listener.Addr().String()
	s.Listener = testTailListener{s.Listener, f.from, f.to}
	der, err := lanCertificate(ap.Addr().String(), h.lan.key)
	must(t, err)
	s.TLS = &tls.Config{Certificates: []tls.Certificate{{Certificate: [][]byte{der}, PrivateKey: h.lan.key}}}
	h.lan.tail, h.lan.tailAccount = ap.Addr().String(), 7
	h.lan.tailBeacon = &publication{id: row.ID, address: row.Address, account: 7, cancel: func() {}}
	h.lan.links = map[pairing.Path]net.Listener{pairing.Tailscale: s.Listener}
	h.lan.listener = s.Listener
	h.lan.app = func(_ bool, w http.ResponseWriter, r *http.Request) { w.WriteHeader(204) }
	h.lan.lastUse = map[string]usage{}
	h.lan.requests = map[string]map[*http.Request]context.CancelFunc{}
	h.lookup = func(_ context.Context, local, remote netip.Addr) (pairing.PersonalDevice, bool) {
		return pairing.PersonalDevice{Ref: "my-client", Name: "Client", Account: 7}, !f.otherUser.Load() && local == ap.Addr() && remote == f.to.AddrPort().Addr()
	}
	n.lookup = func(_ context.Context, local, remote netip.Addr) (pairing.PersonalDevice, bool) {
		return pairing.PersonalDevice{Ref: "my-hub", Name: "Desk", Account: 7}, !f.otherUser.Load() && remote == ap.Addr() && local == f.to.AddrPort().Addr()
	}
	n.browser = &browser{until: time.Now().Add(time.Minute), list: pairing.NearbyList{}, cancel: func() {}}
	n.browser.list.Observe(row, time.Now(), false)
	n.dial = func(ctx context.Context, address, path, key, secret string, lan bool) (*websocket.Conn, error) {
		if address != row.Address || path != "/link/direct" || key != "" || secret != "" || !lan {
			return nil, errors.New("not direct")
		}
		d := websocket.Dialer{TLSClientConfig: &tls.Config{InsecureSkipVerify: true}, NetDialContext: func(ctx context.Context, network, address string) (net.Conn, error) {
			c, e := (&net.Dialer{}).DialContext(ctx, network, realAddr)
			if e != nil {
				return nil, e
			}
			return testTailConn{c, f.to, f.from}, nil
		}}
		c, _, e := d.DialContext(ctx, "wss://"+strings.TrimPrefix(address, "https://")+path, nil)
		return c, e
	}
	s.StartTLS()
	t.Cleanup(s.Close)
	f.phone = s.Client()
	f.phone.Transport.(*http.Transport).DialContext = func(ctx context.Context, network, addr string) (net.Conn, error) {
		if addr != ap.String() {
			return nil, errors.New("unexpected phone destination")
		}
		return (&net.Dialer{}).DialContext(ctx, network, realAddr)
	}
	return f
}
func (f *personalFixture) action() Action {
	return Action{Op: "personal", ID: f.row.ID, Target: f.row.Address, Pin: f.row.Pin, Device: "my-hub"}
}

// Explicitly revoked machines still need the manual flow used by old Hubs.
func (f *personalFixture) revokeEarlierPairing() {
	d := pairing.PersonalDevice{Account: 7, Ref: "my-client"}
	f.h.data.Personal = f.h.data.Personal.Paired("earlier", d).Revoke("earlier")
}

func TestPersonalNodeConfirmationAndRecovery(t *testing.T) {
	f := newPersonalFixture(t)
	f.revokeEarlierPairing()
	n, h := f.n, f.h
	before := n.view().Active
	for _, field := range []string{"identity", "device", "relay", "code", "pin", "expired", "wrong-target"} {
		a := f.action()
		switch field {
		case "identity":
			f.otherUser.Store(true)
		case "device":
			a.Device = "different"
		case "relay":
			a.Relay = true
		case "code":
			a.Code = "code"
		case "pin":
			a.Pin = strings.Repeat("a", 64)
		case "expired":
			a.ID = pairing.NewBeacon()
		case "wrong-target":
			a.Target = "https://100.64.1.4:32160"
		}
		if n.act(a) == nil || len(h.view().Requests) != 0 || len(n.view().Requests) != 0 {
			t.Fatalf("invalid %s was accepted", field)
		}
		f.otherUser.Store(false)
	}
	must(t, n.act(f.action()))
	hq, nq := h.view().Requests[0], n.view().Requests[0]
	if hq.Personal != "Client" || nq.Personal != "Desk" || hq.Verify != "" || nq.Verify != "" || len(h.view().Peers) > 0 || len(n.view().Peers) > 0 {
		t.Fatal("grant at discovery or request time")
	}
	if h.act(Action{Op: "approve", ID: hq.Key}) == nil || n.act(Action{Op: "confirm", ID: nq.Key}) == nil || n.act(Action{Op: "confirm-personal", ID: nq.Key}) == nil {
		t.Fatal("missing explicit consent")
	}
	allow := Action{Op: "approve-personal", ID: hq.Key}
	save := Action{Op: "confirm-personal", ID: nq.Key}
	f.otherUser.Store(true)
	if h.act(allow) == nil {
		t.Fatal("account changed")
	}
	f.otherUser.Store(false)
	must(t, h.act(allow))
	if h.act(allow) == nil {
		t.Fatal("replayed consent")
	}
	f.otherUser.Store(true)
	if n.act(save) == nil {
		t.Fatal("saved after switching account")
	}
	f.otherUser.Store(false)
	must(t, n.act(save))
	if n.view().Active != before || n.selected(h.id.ID).Routes.Tailscale != f.row.Address || h.view().Peers[0].Manage {
		t.Fatal("unexpected scope or switch")
	}
	if n.act(f.action()) == nil {
		t.Fatal("overwrote pairing")
	}
	f.otherUser.Store(true)
	must(t, n.probe(n.selected(h.id.ID))) // existing trust uses the pinned Moki key
}

func TestPersonalPhoneDirectOnly(t *testing.T) {
	f := newPersonalFixture(t)
	f.revokeEarlierPairing()
	h := f.h
	phone := phoneRequest{Op: "personal", Name: "Phone", ID: strings.Repeat("1", 64), Code: f.row.ID}
	call := func(path pairing.Path, remote string, secure bool, want int) phoneReply {
		t.Helper()
		h.Lock()
		h.last = time.Time{}
		h.Unlock()
		data, _ := json.Marshal(phone)
		r := httptest.NewRequest("POST", "/link/phone", bytes.NewReader(data))
		r.RemoteAddr = remote
		r.Header.Set("X-Forwarded-For", f.to.IP.String())
		r.Header.Set("User-Agent", "LifeAgentIOS/test")
		r = r.WithContext(context.WithValue(r.Context(), http.LocalAddrContextKey, f.from))
		if secure {
			r.TLS = &tls.ConnectionState{}
		}
		w := httptest.NewRecorder()
		h.phoneRequest(w, r, path)
		if w.Code != want {
			t.Fatalf("got %d: %s", w.Code, w.Body.String())
		}
		var reply phoneReply
		if want == 200 {
			must(t, json.Unmarshal(w.Body.Bytes(), &reply))
		}
		return reply
	}
	for _, p := range []pairing.Path{pairing.LAN, pairing.Relay} {
		call(p, f.to.String(), true, 403)
	}
	call(pairing.Tailscale, "127.0.0.1:12345", true, 403)
	call(pairing.Tailscale, f.to.String(), false, 403)
	f.otherUser.Store(true)
	call(pairing.Tailscale, f.to.String(), true, 403)
	f.otherUser.Store(false)
	h.lan.tailAccount = 0
	call(pairing.Tailscale, f.to.String(), true, 403)
	h.lan.tailAccount = 7
	phone.Code = pairing.NewBeacon()
	call(pairing.Tailscale, f.to.String(), true, 403)
	phone.Code = f.row.ID
	pending := call(pairing.Tailscale, f.to.String(), true, 200)
	if pending.State != "pending" || len(h.view().Peers) != 0 || h.view().Requests[0].Platform != "iOS" {
		t.Fatal("unexpected grant")
	}
	must(t, h.act(Action{Op: "deny", ID: pending.Key}))
	phone.Op, phone.Key = "check", pending.Key
	if call(pairing.Tailscale, f.to.String(), true, 200).State != "denied" {
		t.Fatal("denial failed")
	}
	phone.Op, phone.Key = "personal", ""
	pending = call(pairing.Tailscale, f.to.String(), true, 200)
	if h.act(Action{Op: "approve-personal", ID: pending.Key, Manage: true}) == nil {
		t.Fatal("unexpected management")
	}
	must(t, h.act(Action{Op: "approve-personal", ID: pending.Key}))
	phone.Op, phone.Key = "check", pending.Key
	if call(pairing.Tailscale, f.to.String(), true, 200).State != "approved" || h.view().Peers[0].Manage {
		t.Fatal("phone not approved with normal scope")
	}
}

func TestDiscoveryDisplayIsOptional(t *testing.T) {
	ap := netip.MustParseAddrPort("192.168.1.4:32160")
	for _, label := range []string{"", "Study", "书房电脑"} {
		raw, err := announcement(pairing.NewBeacon(), ap, 10, label)
		must(t, err)
		var seen []string
		readAnnouncements(raw, ap.Addr(), func(n pairing.Nearby, _ bool) {
			seen = append(seen, n.Display)
			if n.Pin != "" || n.Method != "" {
				t.Fatal("personal info on LAN")
			}
		})
		if !slices.Equal(seen, []string{label}) {
			t.Fatal("bad display")
		}
	}
}

func TestPersonalPresentationIsNotConsent(t *testing.T) {
	row, _ := pairing.Candidate(pairing.NewBeacon(), netip.MustParseAddrPort("100.64.1.2:32160"), pairing.Tailscale)
	ip := addressOf(row)
	labels := &deviceLabels{at: time.Now(), labels: map[netip.Addr]pairing.PersonalDevice{ip: {Name: "Desk", Ref: "local-pair"}}}
	p := &legacyPair{Device: "local-pair", Node: "local-node", Display: "Home"}
	v := View{Role: "node", Status: "已连接", Active: "local", ShortID: "local-node", Nearby: []pairing.Nearby{row}}
	a := Action{Op: "personal-legacy", ID: row.ID, Target: row.Address, Device: p.Device}
	if labels.takeLegacy(a) {
		t.Fatal("no discovery")
	}
	labels.show(t.Context(), &v, p)
	if r := v.Nearby[0]; r.Display != "Home" || r.Machine != "Desk" || r.Method != a.Op || r.Device != p.Device {
		t.Fatal("missing legacy presentation")
	}
	wrong := a
	wrong.Manage = true
	if labels.takeLegacy(wrong) || !labels.takeLegacy(a) || labels.takeLegacy(a) {
		t.Fatal("stale or wrong scope")
	}
	v.Nearby[0] = row
	v.Nearby[0].Pin = strings.Repeat("b", 64)
	v.PersonalNode = true
	labels.show(t.Context(), &v, p)
	if v.Nearby[0].Method != "personal" || labels.takeLegacy(a) {
		t.Fatal("native advertisement was downgraded")
	}
	v.Nearby[0] = row
	labels.show(t.Context(), &v, p)
	v.Nearby = nil
	labels.show(t.Context(), &v, p)
	if labels.takeLegacy(a) {
		t.Fatal("expired discovery")
	}
}

func TestPersonalHideInvalidatesApproval(t *testing.T) {
	f := newPersonalFixture(t)
	f.revokeEarlierPairing()
	must(t, f.n.act(f.action()))
	q := f.h.view().Requests[0]
	must(t, f.h.act(Action{Op: "hide-nearby"}))
	if len(f.h.view().Requests) > 0 || f.h.act(Action{Op: "approve-personal", ID: q.Key}) == nil || len(f.h.view().Peers) > 0 {
		t.Fatal("hidden after request")
	}
}

func TestPersonalRejectChangedOuterPin(t *testing.T) {
	f := newPersonalFixture(t)
	a := f.action()
	a.Pin = strings.Repeat("f", 64)
	f.row.Pin = a.Pin
	f.n.browser.list.Observe(f.row, time.Now(), false)
	if !errors.Is(f.n.act(a), errPersonal) || len(f.h.view().Requests) > 0 {
		t.Fatal("ignored outer key")
	}
}

func TestPersonalLabelsBindOneFreshSelection(t *testing.T) {
	ap := netip.MustParseAddrPort("100.64.1.1:32160")
	device := pairing.PersonalDevice{Name: "Desk", Ref: strings.Repeat("d", 64)}
	labels := deviceLabels{at: time.Now(), labels: map[netip.Addr]pairing.PersonalDevice{ap.Addr(): device}}
	p := &legacyPair{Device: device.Ref, Node: "1234567890", Display: "书房电脑"}
	row, ok := pairing.Candidate(pairing.NewBeacon(), ap, pairing.Tailscale)
	if !ok {
		t.Fatal("missing test candidate")
	}
	v := View{Role: "node", Status: "已连接", ShortID: p.Node, Active: "local", Nearby: []pairing.Nearby{row}}
	show := func() pairing.Nearby { labels.show(t.Context(), &v, p); return v.Nearby[0] }
	if r := show(); r.Method != "personal-legacy" || r.Machine != device.Name || r.Display != p.Display {
		t.Fatal("eligible legacy device not identified")
	}
	act := Action{Op: "personal-legacy", ID: row.ID, Target: row.Address, Device: device.Ref}
	bad := act
	bad.Manage = true
	if labels.takeLegacy(bad) || !labels.takeLegacy(act) || labels.takeLegacy(act) {
		t.Fatal("selection not single-use or wrong scope accepted")
	}
	show()
	labels.shownAt = time.Now().Add(-pairing.BeaconAge)
	if labels.takeLegacy(act) {
		t.Fatal("expired selection")
	}
	other, _ := pairing.Candidate(pairing.NewBeacon(), netip.AddrPortFrom(ap.Addr(), 32161), pairing.Tailscale)
	v.Nearby = []pairing.Nearby{row, other}
	if show().Method != "" || v.Nearby[1].Method != "" || labels.takeLegacy(act) {
		t.Fatal("ambiguous old device")
	}
	v.Nearby = []pairing.Nearby{row}
	v.Peers = []Peer{{Address: row.Address}}
	if show().Method != "" {
		t.Fatal("already saved")
	}
	v.Peers = nil
	v.Active = "another"
	if show().Method != "" {
		t.Fatal("another active hub")
	}
	v.Active = "local"
	v.Nearby[0].Pin = strings.Repeat("a", 64)
	if show().Method != "" {
		t.Fatal("old Node cannot use a new announcement")
	}
	v.PersonalNode = true
	if show().Method != "personal" || labels.takeLegacy(act) {
		t.Fatal("wrong method")
	}
	clear(labels.labels)
	if r := show(); r.Method != "" || r.Device != "" || r.Machine != "" {
		t.Fatal("stale device attribution")
	}
}

func TestPersonalNodeSavesWithoutHubOperator(t *testing.T) {
	f := newPersonalFixture(t)
	h, n := f.h, f.n
	before := n.view().Active
	if !h.view().Network.PersonalDirect {
		t.Fatal("new Hub needs a setting before pairing")
	}
	must(t, n.act(f.action()))
	if len(h.view().Requests)+len(n.view().Requests) != 0 || len(h.view().Peers) != 1 || len(n.view().Peers) != 1 ||
		n.view().Active != before || n.selected(h.id.ID).Routes.Tailscale != f.row.Address || h.view().Peers[0].Manage {
		t.Fatal("personal connection needed approval, changed task source, or failed to persist")
	}
	saved, err := open(filepath.Dir(n.file), "node")
	must(t, err)
	must(t, n.probe(saved.data.Peers[h.id.ID]))
	// The node cannot send management commands through a Tailscale listener.
	if _, err = h.personalNode(nil, n.id.ID, hello{}, lanTransport); !errors.Is(err, errPersonal) {
		t.Fatal("wrong transport allowed")
	}
	// Keep the listener alive as it would be for another device.
	h.data.Peers["existing"] = Peer{ID: "existing", Mobile: true, LAN: true}
	must(t, h.act(Action{Op: "revoke", ID: n.id.ID}))
	if !errors.Is(n.probe(n.selected(h.id.ID)), pairing.ErrRevoked) {
		t.Fatal("revocation did not disconnect the saved peer")
	}
	must(t, n.act(Action{Op: "forget", ID: h.id.ID}))
	h.last = time.Time{}
	must(t, n.act(f.action()))
	if len(h.view().Requests) != 1 || len(n.view().Requests) != 1 || len(n.view().Peers) != 0 {
		t.Fatal("revoked node regained access without approval")
	}
}

func TestPersonalNodeRetriesAfterInterruptedSave(t *testing.T) {
	f := newPersonalFixture(t)
	n, h := f.n, f.h
	file := n.file
	n.file = filepath.Join(t.TempDir(), "missing", "node-pairing.json")
	if n.act(f.action()) == nil || len(h.view().Peers) != 1 || len(n.view().Peers) != 0 {
		t.Fatal("failed local write did not preserve both states")
	}
	h.last, n.file = time.Time{}, file
	must(t, n.act(f.action()))
	if len(n.view().Peers) != 1 || len(h.view().Peers) != 1 {
		t.Fatal("retry failed or created duplicate trust")
	}
}

func TestPersonalNodeDoesNotGrantOnFailure(t *testing.T) {
	for _, reason := range []string{"hidden", "different-owner", "stale-beacon", "same-name", "read-only", "account-changed"} {
		t.Run(reason, func(t *testing.T) {
			f := newPersonalFixture(t)
			h, n := f.h, f.n
			switch reason {
			case "hidden":
				h.data.Hidden = true
			case "different-owner":
				h.lookup = func(context.Context, netip.Addr, netip.Addr) (pairing.PersonalDevice, bool) {
					return pairing.PersonalDevice{Ref: "someone-else", Name: "Client", Account: 11}, true
				}
			case "stale-beacon":
				h.lan.tailBeacon.id = pairing.NewBeacon()
			case "same-name":
				h.data.Peers["another"] = Peer{ID: "another", Name: n.cfg.Name}
			case "read-only":
				h.file = filepath.Join(t.TempDir(), "missing", "hub-pairing.json")
			case "account-changed":
				h.lan.tailAccount = 8
			}
			if n.act(f.action()) == nil || h.data.Peers[n.id.ID].ID != "" || len(n.view().Peers) != 0 || len(h.pending) != 0 {
				t.Fatal("granted or left an orphan request")
			}
		})
	}
}

func TestPersonalPhoneRetryOverTLS(t *testing.T) {
	f := newPersonalFixture(t)
	h := f.h
	post := func(q phoneRequest, want int) phoneReply {
		t.Helper()
		raw, err := json.Marshal(q)
		must(t, err)
		response, err := f.phone.Post(f.row.Address+"/link/phone", "application/json", bytes.NewReader(raw))
		must(t, err)
		defer response.Body.Close()
		if response.StatusCode != want {
			t.Fatalf("%s: got %d want %d", q.Op, response.StatusCode, want)
		}
		var reply phoneReply
		if want == 200 {
			must(t, json.NewDecoder(response.Body).Decode(&reply))
		}
		return reply
	}
	read := func(token string, want int) {
		t.Helper()
		r, err := http.NewRequest("GET", f.row.Address+"/api/device/info", nil)
		must(t, err)
		r.Header.Set("Authorization", "Bearer "+token)
		response, err := f.phone.Do(r)
		must(t, err)
		defer response.Body.Close()
		if response.StatusCode != want {
			t.Fatalf("phone access: got %d want %d", response.StatusCode, want)
		}
	}
	begin := func(token string) phoneRequest {
		t.Helper()
		h.Lock()
		h.last = time.Time{}
		h.Unlock()
		id := fmt.Sprintf("%x", sha256.Sum256([]byte(token)))
		v := post(phoneRequest{Op: "personal", Name: "phone", ID: id, Code: f.row.ID}, 200)
		if !v.Automatic || v.Key == "" || v.State != "pending" {
			t.Fatal("expected verified retry without a desktop prompt")
		}
		return phoneRequest{Op: "check", ID: id, Key: v.Key}
	}
	lost := begin("first")
	retry := begin("second")
	if post(lost, 200).State != "denied" {
		t.Fatal("stale reply still usable")
	}
	h.Lock()
	file := h.file
	h.file = filepath.Join(t.TempDir(), "missing", "hub-pairing.json")
	h.Unlock()
	post(retry, 503)
	read("second", 401)
	h.Lock()
	h.file = file
	h.Unlock()
	if post(retry, 200).State != "approved" || len(h.view().Peers) != 1 || len(h.view().Requests) != 0 {
		t.Fatal("retry needs an operator or grants multiple credentials")
	}
	read("first", 401)
	read("second", 204)
	saved, err := open(filepath.Dir(file), "hub")
	must(t, err)
	if saved.data.Personal.Devices[retry.ID] != "my-client" || saved.data.Peers[retry.ID].Manage {
		t.Fatal("wrong saved phone binding or access")
	}
}

func TestPersonalPhoneAutomaticCheck(t *testing.T) {
	for _, platform := range []string{"Android", "iOS"} {
		t.Run(platform, func(t *testing.T) {
			f := newPersonalFixture(t)
			h := f.h
			const token = "test-only-phone-credential"
			id := fmt.Sprintf("%x", sha256.Sum256([]byte(token)))
			req := phoneRequest{Op: "personal", Name: "phone", ID: id, Code: f.row.ID}
			call := func(op string, path pairing.Path, remote string, want int) phoneReply {
				t.Helper()
				req.Op = op
				raw, _ := json.Marshal(req)
				r := httptest.NewRequest("POST", "https://hub/link/phone", bytes.NewReader(raw))
				r.RemoteAddr = remote
				if platform == "iOS" {
					r.Header.Set("User-Agent", "LifeAgentIOS/test")
				}
				r = r.WithContext(context.WithValue(r.Context(), http.LocalAddrContextKey, f.from))
				w := httptest.NewRecorder()
				h.phoneRequest(w, r, path)
				if w.Code != want {
					t.Fatalf("%s: got %d %s", op, w.Code, w.Body.String())
				}
				var v phoneReply
				if want == 200 {
					must(t, json.Unmarshal(w.Body.Bytes(), &v))
				}
				return v
			}
			begin := func() {
				t.Helper()
				h.last = time.Time{}
				req.Key = ""
				v := call("personal", pairing.Tailscale, f.to.String(), 200)
				if v.State != "pending" || !v.Automatic || v.Key == "" || len(h.view().Requests) != 0 || len(h.view().Peers) != 0 {
					t.Fatal("unexpected first response or approval prompt")
				}
				req.Key = v.Key
			}
			begin()
			call("cancel", pairing.Tailscale, f.to.String(), 200)
			if call("check", pairing.Tailscale, f.to.String(), 200).State != "denied" || len(h.view().Peers) != 0 {
				t.Fatal("canceled request granted")
			}
			begin()
			call("check", pairing.LAN, f.to.String(), 403)
			call("check", pairing.Relay, f.to.String(), 403)
			call("check", pairing.Tailscale, "100.64.1.5:9999", 403)
			f.otherUser.Store(true)
			call("check", pairing.Tailscale, f.to.String(), 403)
			f.otherUser.Store(false)
			if len(h.view().Peers) != 0 {
				t.Fatal("changed source granted")
			}
			// A reconnect changes the source port, not the verified device.
			for range 2 {
				if call("check", pairing.Tailscale, "100.64.1.3:51234", 200).State != "approved" {
					t.Fatal("automatic approval or retry failed")
				}
			}
			view := h.view()
			if len(view.Peers) != 1 || view.Peers[0].Manage || view.Peers[0].Platform != platform || len(h.pending) != 0 {
				t.Fatal("wrong phone scope or duplicate")
			}
			raw, err := json.Marshal(view)
			must(t, err)
			if bytes.Contains(raw, []byte("my-client")) || bytes.Contains(raw, []byte("Account")) {
				t.Fatal("private binding leaked")
			}
			read := func(want int) {
				r := httptest.NewRequest("GET", "https://hub/api/device/info", nil)
				r.Header.Set("Authorization", "Bearer "+token)
				w := httptest.NewRecorder()
				h.phoneRequest(w, r, pairing.Tailscale)
				if w.Code != want {
					t.Fatalf("phone grant: got %d want %d", w.Code, want)
				}
			}
			read(204)
			h.data.Peers["keep"] = Peer{ID: "keep", LAN: true}
			must(t, h.act(Action{Op: "revoke", ID: id}))
			read(401)
			h.last = time.Time{}
			req.Key, req.ID = "", strings.Repeat("a", 64)
			v := call("personal", pairing.Tailscale, f.to.String(), 200)
			if v.Automatic || len(h.view().Requests) != 1 {
				t.Fatal("fresh credential bypassed revocation")
			}
			req.Key = v.Key
			if call("check", pairing.Tailscale, f.to.String(), 200).State != "pending" {
				t.Fatal("missing manual recovery")
			}
			must(t, h.act(Action{Op: "approve-personal", ID: req.Key}))
			if call("check", pairing.Tailscale, f.to.String(), 200).State != "approved" {
				t.Fatal("manual recovery failed")
			}
		})
	}
}
