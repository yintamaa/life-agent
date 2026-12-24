package pairing

import (
	"bytes"
	"net/netip"
	"testing"
)

func TestOnlyOwnOnlineTailscaleDevices(t *testing.T) {
	raw := []byte(`{"BackendState":"Running","Self":{"Online":true,"UserID":1,"TailscaleIPs":["100.65.0.1"]},"Peer":{
 "allowed":{"Online":true,"UserID":1,"TailscaleIPs":["fd00::1","100.65.0.2"]},
 "tagged":{"Online":true,"UserID":1,"Tags":["tag:device"],"TailscaleIPs":["100.65.0.3"]},
 "other":{"Online":true,"UserID":2,"TailscaleIPs":["100.65.0.4"]},
 "offline":{"UserID":1,"TailscaleIPs":["100.65.0.5"]},
 "bad":{"Online":true,"UserID":1,"TailscaleIPs":["127.0.0.1","192.168.1.2"]}}}`)
	local := netip.MustParseAddr("100.65.0.1")
	if id, got := TailscaleAudience(raw, local, 0); id != 1 || len(got) != 1 || got[0].String() != "100.65.0.2" {
		t.Fatal(got)
	}
	if id, got := TailscaleAudience(raw, local, 2); id != 0 || len(got) > 0 {
		t.Fatal("different account reused an earlier opt-in")
	}
	if id, got := TailscaleAudience(raw, local, 1); id != 1 || len(got) != 1 {
		t.Fatal("saved account should resume discovery")
	}
	for _, data := range [][]byte{
		nil,
		bytes.ReplaceAll(raw, []byte("Running"), []byte("Stopped")),
		bytes.Replace(raw, []byte(`"Online":true`), []byte(`"Online":false`), 1),
		bytes.Replace(raw, []byte(`"UserID":1`), []byte(`"UserID":0`), 1),
		bytes.Replace(raw, []byte(`"UserID":1`), []byte(`"UserID":1,"Tags":["tag:shared"]`), 1),
	} {
		if id, got := TailscaleAudience(data, local, 0); id != 0 || len(got) != 0 {
			t.Fatal("unverified Tailscale account")
		}
	}
	if id, got := TailscaleAudience(raw, local.Next(), 0); id != 0 || got != nil {
		t.Fatal("wrong source address")
	}
	if id, got := TailscaleAudience(bytes.Replace(raw, []byte(`"UserID":1`), []byte(`"UserID":3`), 1), local, 0); id != 3 || len(got) != 0 {
		t.Fatal("a valid account without personal peers must be distinct from an unavailable client")
	}
}
