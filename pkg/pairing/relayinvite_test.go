package pairing

import (
	"encoding/base64"
	"strings"
	"testing"
)

func TestRelayInvite(t *testing.T) {
	v := RelayInvite{"023456789", strings.Repeat("a", 64), strings.Repeat("b", 64), "https://relay.example.org"}
	qr, err := v.QR()
	if err != nil {
		t.Fatal(err)
	}
	if got, err := ParseRelayInvite(" " + qr + "\n"); err != nil || got != v {
		t.Fatalf("round trip: %+v, %v", got, err)
	}
	for _, raw := range []string{qr + "?", v.Code, strings.Repeat(" ", 2050) + qr, strings.Replace(qr, ":3:", ":2:", 1), RelayPrefix + base64.RawURLEncoding.EncodeToString([]byte(`{"Relay":"https://example.org/"}`))} {
		if _, err := ParseRelayInvite(raw); err == nil {
			t.Fatal("accepted malformed invitation")
		}
	}
	for _, bad := range []RelayInvite{{"012345678 ", v.Pin, v.Node, v.Relay}, {"12345678a", v.Pin, v.Node, v.Relay}, {v.Code, "", v.Node, v.Relay}, {v.Code, v.Pin, "x", v.Relay}, {v.Code, v.Pin, v.Node, "https://user@example.org"}, {v.Code, v.Pin, v.Node, "http://127.0.0.1"}, {v.Code, v.Pin, v.Node, ""}} {
		if _, err := bad.QR(); err == nil {
			t.Fatalf("accepted %+v", bad)
		}
	}
	if RelayRoot("https://relay.example.org/") != v.Relay {
		t.Fatal("root normalization")
	}
	for _, raw := range []string{"https://中继.example", "https://a_b.example", "https://-bad.example", "https://example..org", "https://host/%2f", "https://[::1%25lo0]"} {
		if RelayRoot(raw) != "" {
			t.Errorf("invalid origin %q", raw)
		}
	}
	for _, raw := range []string{"https://[::1]:443", "https://127.0.0.1:8443", "https://r-2.example.org"} {
		if RelayRoot(raw) != raw {
			t.Errorf("rejected origin %q", raw)
		}
	}
}
