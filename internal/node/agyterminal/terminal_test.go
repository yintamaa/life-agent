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
	dir, err := os.MkdirTemp("", "la-agy-")
	if err != nil {
		t.Fatal(err)
	}
	defer os.RemoveAll(dir)
	const id = "11111111-1111-1111-1111-111111111111"
	var lock, db *os.File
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
		} else {
			db = f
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
	if err := Act(ctx, path, id, "probe", ""); err != nil {
		t.Fatal(err)
	}
	// agy 1.6.4 closes its database while idle but retains the terminal lock.
	// lsof may report a nonzero exit status with a valid single owner.
	db.Close()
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

func TestAgyTerminalArgs(t *testing.T) {
	for _, args := range [][]string{nil, {"-c"}, {"--conversation", "id"}, {"--resume=id"}, {"-r", "id"},
		{"--no-server", "--sandbox", "--model", "local", "-i", "a b"}, {"--effort=high", "--prompt-interactive", "-p"}} {
		if !terminalArgs(args) {
			t.Errorf("missed interactive command %q", args)
		}
	}
	for _, args := range [][]string{{"-p", "text"}, {"--model", "local", "--print=text"}, {"--prompt", "text"},
		{"acp"}, {"agentview"}, {"--server"}, {"--remote-control"}, {"--remote-agent"}, {"--hub"}, {"--help"},
		{"--version"}, {"--resume"}, {"login"}, {"server", "start"}, {"--agent", "test", "models"}, {"--future"}} {
		if terminalArgs(args) {
			t.Errorf("unexpected pairing for %q", args)
		}
	}
}

func TestAgyTerminalOwner(t *testing.T) {
	const id = "11111111-1111-1111-1111-111111111111"
	dir := t.TempDir()
	for _, p := range sessionFiles(dir, id) {
		if err := os.MkdirAll(filepath.Dir(p), 0700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(p, nil, 0600); err != nil {
			t.Fatal(err)
		}
	}
	for _, tc := range []struct{ lock, db, want int }{
		{0, 12, 0}, {-1, 12, 0}, {12, -1, 0}, {12, 13, 0}, {12, 12, 12}, {12, 0, 12},
	} {
		held := map[string]int{id + ".lock": tc.lock, id + ".db": tc.db}
		if got := Owner(dir, id, held); got != tc.want {
			t.Errorf("lock %d, db %d: got %d, want %d", tc.lock, tc.db, got, tc.want)
		}
	}
	if err := os.Remove(filepath.Join(dir, "conversations", id+".db")); err != nil {
		t.Fatal(err)
	}
	if Owner(dir, id, map[string]int{id + ".lock": 12}) != 0 {
		t.Fatal("missing database")
	}
}
