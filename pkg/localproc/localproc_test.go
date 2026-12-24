package localproc

import (
	"net"
	"os"
	"path/filepath"
	"testing"
)

func TestPrivateSocketAndLock(t *testing.T) {
	dir, err := SocketDir("moki-test-")
	if err != nil {
		t.Fatal(err)
	}
	defer os.RemoveAll(dir)
	if err := PrivateDir(dir, true); err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(dir, "sock")
	ln, err := net.Listen("unix", path)
	if err != nil {
		t.Fatal(err)
	}
	defer ln.Close()
	if !PrivateSocket(path) {
		t.Error("socket is not private")
	}
	lock := filepath.Join(dir, "lock")
	if PrivateSocket(lock) {
		t.Error("missing file accepted")
	}
	first, err := Lock(lock)
	if err != nil {
		t.Fatal(err)
	}
	defer first.Close()
	if PrivateSocket(lock) {
		t.Error("regular file accepted as socket")
	}
	if second, err := Lock(lock); err == nil {
		second.Close()
		t.Fatal("duplicate lock")
	}
	first.Close()
	again, err := Lock(lock)
	if err != nil {
		t.Fatal(err)
	}
	again.Close()
}
