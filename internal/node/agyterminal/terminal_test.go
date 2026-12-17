package agyterminal

import (
	"context"
	"encoding/json"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"sync/atomic"
	"testing"
	"time"
)

func TestAgyTerminalPair(t *testing.T) {
	dir, err := os.MkdirTemp("/tmp", "la-agy-")
	if err != nil {
		t.Fatal(err)
	}
	defer os.RemoveAll(dir)
	const id = "11111111-1111-1111-1111-111111111111"
	var lock *os.File
	for _, path := range []string{"presence/" + id + ".lock", "conversations/" + id + ".db"} {
		if err := os.MkdirAll(filepath.Dir(filepath.Join(dir, path)), 0700); err != nil {
			t.Fatal(err)
		}
		f, err := os.Create(filepath.Join(dir, path))
		if err != nil {
			t.Fatal(err)
		}
		defer f.Close()
		if filepath.Ext(path) == ".lock" {
			lock = f
		}
	}
	var calls atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/healthz" {
			if r.Header.Get("X-Antigravity-Csrf-Token") != "" {
				t.Error("sent token in probe")
			}
			return
		}
		if r.Method != "POST" || r.Header.Get("X-Antigravity-Csrf-Token") != "pair" || r.Header.Get("Connect-Protocol-Version") != "1" {
			t.Error("bad headers")
		}
		var m struct {
			CascadeID string
			Items     []struct{ Text string }
		}
		if json.NewDecoder(r.Body).Decode(&m) != nil || m.CascadeID != id {
			t.Error("wrong session")
		}
		switch calls.Add(1) {
		case 1:
			if filepath.Base(r.URL.Path) != "SendUserCascadeMessage" || len(m.Items) != 1 || m.Items[0].Text != "exact text" {
				t.Error("wrong input")
			}
		case 2:
			if filepath.Base(r.URL.Path) != "CancelCascadeInvocation" || len(m.Items) != 0 {
				t.Error("bad cancellation")
			}
		default:
			t.Error("unexpected replay")
		}
	}))
	defer srv.Close()
	path := filepath.Join(dir, "local.sock")
	ln, err := net.Listen("unix", path)
	if err != nil {
		t.Fatal(err)
	}
	defer ln.Close()
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	go serve(ctx, ln, dir, os.Getpid(), "pair")
	for _, a := range []string{"probe", "send", "interrupt"} {
		if err := Act(ctx, path, id, a, "exact text"); err != nil {
			t.Fatal(a, err)
		}
	}
	if Act(ctx, path, id, "approve", "") == nil {
		t.Fatal("arbitrary actions allowed")
	}
	lock.Close()
	if Act(ctx, path, id, "send", "wrong") == nil || calls.Load() != 2 {
		t.Fatal("accepted after lock loss")
	}
}
