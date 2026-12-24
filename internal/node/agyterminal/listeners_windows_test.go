package agyterminal

import (
	"net"
	"os"
	"slices"
	"testing"
)

func TestWindowsChildListeners(t *testing.T) {
	ln, err := net.Listen("tcp4", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer ln.Close()
	addresses, err := childListeners(t.Context(), os.Getpid())
	if err != nil || !slices.Contains(addresses, ln.Addr().String()) {
		t.Fatal("missing test listener", err)
	}
	others, err := childListeners(t.Context(), os.Getppid())
	if err != nil || slices.Contains(others, ln.Addr().String()) {
		t.Fatal("wrong owner", err)
	}
}
