package node

import (
	"context"
	"io"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"testing"
	"time"

	"github.com/yintamaa/life-agent/pkg/localproc"
	"golang.org/x/sys/windows"
)

func TestWindowsPeer(t *testing.T) {
	dir, err := localproc.SocketDir("moki-test-")
	if err != nil {
		t.Fatal(err)
	}
	defer os.RemoveAll(dir)
	path := filepath.Join(dir, "owner")
	ln, err := net.Listen("unix", path)
	if err != nil {
		t.Fatal(err)
	}
	defer ln.Close()
	c, err := net.DialTimeout("unix", path, time.Second)
	if err != nil {
		t.Fatal(err)
	}
	defer c.Close()
	conn, err := ln.Accept()
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()
	if pid := ownerContext(t.Context(), conn).Value(ownerPIDKey{}); pid != os.Getpid() {
		for _, end := range []net.Conn{conn, c} {
			raw, err := end.(*net.UnixConn).SyscallConn()
			if err == nil {
				raw.Control(func(fd uintptr) {
					got, err := peerProcessID(windows.Handle(fd))
					t.Logf("peer PID: %d, error: %v", got, err)
				})
			}
		}
		t.Fatalf("expected a verified peer, got %v", pid)
	}
}

func TestWindowsOwners(t *testing.T) {
	if file := os.Getenv("MOKI_TEST_OWNER_LOCK"); file != "" {
		f, err := os.Open(file)
		if err != nil {
			t.Fatal(err)
		}
		defer f.Close()
		os.Stdout.WriteString("x")
		io.Copy(io.Discard, os.Stdin)
		return
	}
	ctx, cancel := context.WithTimeout(t.Context(), 20*time.Second)
	defer cancel()
	exe, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	lock := filepath.Join(t.TempDir(), "测试.lock")
	if err := os.WriteFile(lock, nil, 0600); err != nil {
		t.Fatal(err)
	}
	start := func() *exec.Cmd {
		cmd := exec.CommandContext(ctx, exe, "-test.run=^TestWindowsOwners$")
		cmd.Env = append(os.Environ(), "MOKI_TEST_OWNER_LOCK="+lock)
		cmd.Stderr = os.Stderr
		in, err := cmd.StdinPipe()
		if err != nil {
			t.Fatal(err)
		}
		out, err := cmd.StdoutPipe()
		if err != nil {
			t.Fatal(err)
		}
		if err := cmd.Start(); err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() {
			in.Close()
			if cmd.ProcessState == nil {
				cmd.Wait()
			}
		})
		var ready [1]byte
		if _, err := io.ReadFull(out, ready[:]); err != nil || ready[0] != 'x' {
			t.Fatal("child did not open lock", err)
		}
		return cmd
	}
	check := func(pid, want int) {
		t.Helper()
		got, err := localproc.FileOwners(ctx, []string{lock}, pid)
		if err != nil || got[filepath.Base(lock)] != want {
			t.Fatal("wrong active writer", got, err, want)
		}
	}
	check(0, 0)
	child := start()
	pid := child.Process.Pid
	if alive, err := localproc.ProcessRunning(pid); !alive || err != nil {
		t.Fatal(alive, err)
	}
	if info := sessionProcesses(ctx, []int{pid})[pid]; info.start.IsZero() || info.comm == "" {
		t.Fatal("missing process identity")
	}
	check(0, pid)
	check(pid, pid)
	check(os.Getpid(), 0)
	other := start()
	check(0, localproc.Shared)
	for _, cmd := range []*exec.Cmd{child, other} {
		cmd.Process.Kill()
		cmd.Wait()
	}
	check(0, 0)
	if alive, err := localproc.ProcessRunning(pid); alive || err != nil {
		t.Fatal(alive, err)
	}
}
