package pairing

import (
	"net/netip"
	"testing"
	"time"
)

func TestNearby(t *testing.T) {
	id := NewBeacon()
	if id == NewBeacon() || len(BeaconLabel(id)) != 6 {
		t.Fatal("unstable beacon")
	}
	for _, s := range []string{"", "moki-", "moki-12345678901234567890123X", id + " ", "123456789", "000000000000"} {
		if BeaconLabel(s) != "" {
			t.Fatal("unexpected service")
		}
	}
	lan, ok := Candidate(id, netip.MustParseAddrPort("192.168.1.5:32160"), LAN)
	if !ok {
		t.Fatal("missing LAN")
	}
	tail, ok := Candidate(id, netip.MustParseAddrPort("100.68.1.2:32191"), Tailscale)
	if !ok {
		t.Fatal("missing Tailscale")
	}
	if n, ok := ParseDatagram(tail.Datagram(), netip.MustParseAddr("100.68.1.2")); !ok || n != tail {
		t.Fatalf("datagram %q", tail.Datagram())
	}
	for _, addr := range []string{"127.0.0.1:32160", "8.8.8.8:32160", "100.68.1.2:32160", "192.168.1.2:80", "192.168.1.2:32192", "[::1]:32160"} {
		if _, ok := Candidate(id, netip.MustParseAddrPort(addr), LAN); ok {
			t.Fatal(addr)
		}
	}
	if _, ok := ParseDatagram(tail.Datagram(), netip.MustParseAddr("192.168.1.5")); ok {
		t.Fatal("wrong network")
	}
	now := time.Now()
	l := NearbyList{}
	l.Observe(lan, now, false)
	l.Observe(tail, now, false)
	l.Observe(tail, now.Add(time.Second), false)
	if rows := l.Live(now); len(rows) != 2 || rows[0] != lan {
		t.Fatal(rows)
	}
	if rows := l.Live(now.Add(BeaconAge)); len(rows) != 1 || rows[0] != tail {
		t.Fatal(rows)
	}
	l.Observe(tail, now, true)
	if len(l.Live(now)) != 0 {
		t.Fatal("stale")
	}
}
