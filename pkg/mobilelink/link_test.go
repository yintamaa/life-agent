package mobilelink

import "testing"

func TestOrigins(t *testing.T) {
	const addr = "https://hub.example.org:8443"
	if v, e := Encode(addr); e != nil || v != "life-agent:connect:"+addr {
		t.Fatal(v, e)
	}
	for _, bad := range []string{"http://hub.example.org", "https://x@hub.example.org", addr + "/token", addr + "?secret", addr + "#t", "https://localhost", "https://127.0.0.1", "https://a..b", "https://hub:65536", "https://hub:0"} {
		if _, e := Encode(bad); e == nil {
			t.Error(bad)
		}
	}
}
