package pairing

import (
	"net/netip"
	"strings"
	"testing"
	"time"
)

func TestPersonalRequiresStatusAndWhoIs(t *testing.T) {
	const status = `{"BackendState":"Running","Self":{"ID":"alpha","UserID":7,"Online":true,"HostName":"My computer","TailscaleIPs":["100.64.0.1"]},"Peer":{"peer":{"ID":"beta","PublicKey":"public","UserID":7,"Online":true,"HostName":"Desk","TailscaleIPs":["100.64.0.2"]}}}`
	const whois = `{"UserProfile":{"ID":7},"Node":{"StableID":"beta","Key":"public","User":7,"Addresses":["100.64.0.2/32"],"Online":true}}`
	local := netip.MustParseAddr("100.64.0.1")
	remote := local.Next()
	info, ok := TailscaleIdentity([]byte(status), []byte(whois), local, remote)
	if !ok || info.Name != "Desk" || len(info.Ref) != 64 || info.Account != 7 || TailscaleName([]byte(status), local, 7) != "My computer" || TailscaleName([]byte(status), local, 1) != "" {
		t.Fatal("verified device missing")
	}
	for _, tc := range []struct{ status, whois string }{
		{"", whois}, {status, ""},
		{strings.ReplaceAll(status, "Running", "Stopped"), whois},
		{strings.Replace(status, `"Online":true`, `"Online":true,"Tags":["tag:machine"]`, 1), whois},
		{strings.Replace(status, `"ID":"beta"`, `"ID":"beta","ShareeNode":true`, 1), whois},
		{strings.ReplaceAll(status, `"ID":"beta"`, `"ID":"alpha"`), whois},
		{strings.Replace(status, `"Online":true`, `"Online":false`, 1), whois},
		{strings.ReplaceAll(status, `"public"`, `"different"`), whois},
		{strings.ReplaceAll(status, `"UserID":7`, `"UserID":8`), whois},
		{strings.ReplaceAll(status, `"ID":"beta"`, `"ID":"beta","KeyExpiry":"2000-01-01T00:00:00Z"`), whois},
		{status, strings.ReplaceAll(whois, "beta", "gamma")},
		{status, strings.ReplaceAll(whois, `"ID":7`, `"ID":8`)},
		{status, strings.ReplaceAll(whois, `"User":7`, `"User":8`)},
		{status, strings.ReplaceAll(whois, `"Online":true`, `"Online":false`)},
		{status, strings.ReplaceAll(whois, `"Online":true`, `"Expired":true`)},
		{status, strings.ReplaceAll(whois, `"Online":true`, `"Tags":["tag:a"]`)},
		{status, strings.ReplaceAll(whois, `"Online":true`, `"Sharer":2`)},
		{status, strings.ReplaceAll(whois, "/32", "/24")},
	} {
		if _, ok := TailscaleIdentity([]byte(tc.status), []byte(tc.whois), local, remote); ok {
			t.Error("accepted inconsistent identity", tc)
		}
	}
	for _, addr := range []netip.Addr{remote.Next(), local, netip.MustParseAddr("192.168.1.4")} {
		if _, ok := TailscaleIdentity([]byte(status), []byte(whois), local, addr); ok {
			t.Fatal("accepted unrelated socket")
		}
	}
}

func TestPersonalDatagrams(t *testing.T) {
	ap := netip.MustParseAddrPort("100.64.1.1:32160")
	original, _ := Candidate(NewBeacon(), ap, Tailscale)
	pin := strings.Repeat("a", 64)
	msg := original.PersonalDatagram(pin, "书房 Mac mini")
	row, ok := ParseDatagram(msg, ap.Addr())
	if !ok || row.Pin != pin || row.Display != "书房 Mac mini" || row.Method != "" || row.Device != "" || row.Address != original.Address {
		t.Fatal("bad directed packet")
	}
	code, _ := Invite(ap, Code())
	if _, err := row.DirectCode(code); err != nil {
		t.Fatal(err)
	}
	for _, s := range []string{msg + "\x00", msg + "\u202e", msg + "\n", msg + " ", msg + strings.Repeat("a", 48), msg[:107], msg[:40], strings.Replace(msg, pin, "short", 1), strings.Replace(msg, pin, strings.ToUpper(pin), 1)} {
		if _, ok := ParseDatagram(s, ap.Addr()); ok {
			t.Fatal("bad personal datagram accepted")
		}
	}
	lan, _ := Candidate(NewBeacon(), netip.MustParseAddrPort("192.168.1.2:32160"), LAN)
	if lan.PersonalDatagram(pin, "ignored") != "" || original.PersonalDatagram("", "ignored") != "" {
		t.Fatal("unbound personal packet")
	}
	now := time.Now()
	list := NearbyList{}
	list.Observe(original, now, false)
	list.Observe(row, now, false)
	list.Observe(original, now.Add(3*time.Second), false)
	if rows := list.Live(now); len(rows) != 1 || rows[0] != row {
		t.Fatal("duplicate or downgraded row")
	}
	list.Observe(original, now.Add(BeaconAge), false)
	if rows := list.Live(now.Add(BeaconAge)); len(rows) != 1 || rows[0] != original {
		t.Fatal("legacy packet retained stale pin")
	}
}
