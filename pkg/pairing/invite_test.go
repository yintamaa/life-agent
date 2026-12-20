package pairing

import (
	"net/netip"
	"strings"
	"testing"
)

func TestInvite(t *testing.T) {
	for _, addr := range []string{"192.168.1.11:32160", "10.0.0.1:32191", "172.31.255.254:32172", "100.64.12.1:32167", "100.127.255.254:32160"} {
		ap := netip.MustParseAddrPort(addr)
		for _, n := range []string{"000000001", "999999999", "123456789"} {
			s, err := Invite(ap, n)
			if err != nil {
				t.Fatal(err)
			}
			got, code, err := ParseInvite(strings.ToLower(s[:4] + " " + s[4:8] + "-" + s[8:]))
			if got != ap || code != n || err != nil {
				t.Fatal(got, code, err)
			}
			if n == "123456789" {
				t.Log(addr, s)
			}
		}
	}
	for _, addr := range []string{"localhost", "127.0.0.1:32160", "8.8.8.8:32160", "10.0.0.1:80", "[::1]:32160"} {
		ap, _ := netip.ParseAddrPort(addr)
		if _, err := Invite(ap, "000111222"); err == nil {
			t.Fatal(addr)
		}
	}
	for _, s := range []string{"1234", "ZZZZZZZZZZZZ", "000000ZZZZZZ", "A0000000000!"} {
		if _, _, err := ParseInvite(s); err == nil {
			t.Fatal(s)
		}
	}
}

func TestPhoneDigits(t *testing.T) {
	if got := PhoneDigits(strings.Repeat("a", 64), strings.Repeat("b", 64), "example"); got != "45606514" {
		t.Fatal(got)
	}
}
