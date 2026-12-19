package pairing

import (
	"context"
	"net"
	"testing"
	"time"
)

func TestChannel(t *testing.T) {
	seed := NewSeed()
	a, _ := FromSeed(seed)
	again, _ := FromSeed(seed)
	b, _ := FromSeed(NewSeed())
	if a.ID != again.ID || a.ID == b.ID {
		t.Fatal("identity")
	}
	for _, pin := range []string{"", a.ID, b.ID} {
		x, y := net.Pipe()
		ctx, cancel := context.WithTimeout(t.Context(), time.Second*3)
		done := make(chan *Channel, 1)
		go func() { s, _ := a.Connect(ctx, x, true, ""); done <- s }()
		c, err := b.Connect(ctx, y, false, pin)
		s := <-done
		x.Close()
		y.Close()
		cancel()
		if pin == b.ID {
			if err == nil {
				t.Fatal("pin")
			}
			continue
		}
		if err != nil || s == nil || s.Peer != b.ID || c.Peer != a.ID || s.Verify != c.Verify {
			t.Fatal(err)
		}
	}
}
func TestEndpoints(t *testing.T) {
	for _, u := range []string{"http://example.org", "https://user@example.org", "https://host/a", "file:///"} {
		if _, err := Endpoint(u); err == nil {
			t.Fatal(u)
		}
	}
}
