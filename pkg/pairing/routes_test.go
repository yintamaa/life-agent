package pairing

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"net/netip"
	"strings"
	"testing"
	"time"
)

func TestRoutesAndInvite(t *testing.T) {
	r := Routes{"https://192.168.1.11:32160", "https://100.64.12.1:32167", "https://relay.example.org"}
	if !r.Valid() {
		t.Fatal("rejected private and relay URLs")
	}
	for _, bad := range []Routes{{LAN: "https://example.com:32160"}, {LAN: "https://10.0.0.1:80"}, {LAN: r.Tailscale}, {Tailscale: r.LAN}, {Relay: "https://a@host/"}, {Relay: "http://127.0.0.1:9000"}, {Relay: "https://host/secret"}, {Relay: "https://host/?token=x"}, {Relay: "https://host:0"}, {Relay: "https://host:"}, {Relay: "https://host:65536"}} {
		if bad.Valid() {
			t.Fatalf("accepted %+v", bad)
		}
	}
	code, _ := Invite(netip.MustParseAddrPort("192.168.1.11:32160"), "123456789")
	m := MultiInvite{code, strings.Repeat("a", 64), r}
	qr, err := m.QR()
	if err != nil {
		t.Fatal(err)
	}
	b, err := base64.RawURLEncoding.DecodeString(strings.TrimPrefix(qr, "life-agent:pair:2:"))
	var got MultiInvite
	if err != nil || json.Unmarshal(b, &got) != nil || got != m || strings.Contains(string(b), "Secret") {
		t.Fatal("invalid mobile QR")
	}
	m.LAN = "https://192.168.1.12:32160"
	if _, err = m.QR(); err == nil {
		t.Fatal("address mismatch")
	}
}

func TestCheckRoutes(t *testing.T) {
	ctx, cancel := context.WithTimeout(t.Context(), 2*time.Second)
	defer cancel()
	started := make(chan struct{}, 3)
	result := make(chan []Check, 1)
	go func() {
		result <- CheckRoutes(ctx, Routes{"l", "t", "r"}, func(ctx context.Context, k Path, addr string) error {
			started <- struct{}{}
			<-ctx.Done()
			if k == LAN {
				return errors.New("offline")
			}
			return nil
		})
	}()
	for range 3 {
		select {
		case <-started:
		case <-ctx.Done():
			t.Fatal("probes serialized")
		}
	}
	cancel()
	checks := <-result
	if Preferred(checks) != Tailscale || checks[0].State != "offline" || checks[2].LatencyMS <= 0 {
		t.Fatal(checks)
	}
	checks[1].State = "offline"
	if Preferred(checks) != Relay {
		t.Fatal("relay fallback")
	}
	checks[1].State = "revoked"
	if Preferred(checks) != "" {
		t.Fatal("authorization bypass")
	}
	missing := CheckRoutes(t.Context(), Routes{}, func(context.Context, Path, string) error { panic("probe without address") })
	if len(missing) != 3 || Preferred(missing) != "" || missing[0].State != "unconfigured" {
		t.Fatal(missing)
	}
}
