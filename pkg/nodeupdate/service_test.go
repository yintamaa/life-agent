package nodeupdate

import (
	"context"
	"errors"
	"net"
	"net/rpc"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"testing"
	"time"
)

// Exercise the actual descriptors and codecs without any dependency on the
// application's binary, config or node protocol.
type echo struct{ parent *rpc.Client }

func (e *echo) Init(v string, out *string) error {
	if v == "wait" {
		time.Sleep(2 * time.Second)
	}
	return e.parent.Call("Host.Echo", v, out)
}
func (*echo) Echo(v string, out *string) error { *out = "reply:" + v; return nil }

func TestMain(m *testing.M) {
	if len(os.Args) == 2 && os.Args[1] == WorkerArg {
		if Serve(func(c *rpc.Client) (any, func()) { return &echo{c}, func() {} }) != nil {
			os.Exit(2)
		}
		return
	}
	os.Exit(m.Run())
}

func save(t *testing.T, path, content string) {
	t.Helper()
	if err := os.WriteFile(path+".new", []byte(content), 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.Rename(path+".new", path); err != nil {
		t.Fatal(err)
	}
}

type target struct {
	ok     string
	active *Image
}

func (t *target) Apply(image *Image, raw []byte) error {
	if string(raw) == "broken" {
		return errors.New("invalid config")
	}
	t.active, t.ok = image, string(raw)
	return nil
}
func (t *target) Status() Status {
	return Status{Current: WorkerStatus{SHA256: t.active.Digest, Version: t.ok}}
}

type stagedTarget struct {
	target
	cfg, upgrade sync.Once
	entered      chan string
	advance      chan struct{}
}

func (t *stagedTarget) Apply(image *Image, raw []byte) error {
	pause := func(op string) {
		t.entered <- op
		<-t.advance
	}
	if image == t.active {
		t.cfg.Do(func() { pause("reload") })
	} else {
		t.upgrade.Do(func() { pause("upgrade") })
	}
	return t.target.Apply(image, raw)
}

func TestUpgradeWaitsForReloadButConcurrentRollbackIsRefused(t *testing.T) {
	dir := t.TempDir()
	cfg, exe := filepath.Join(dir, "cfg"), filepath.Join(dir, "program")
	save(t, cfg, "config")
	save(t, exe, "A")
	s, err := Open(dir, cfg, exe, exe)
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	initial := s.Initial()
	host := &stagedTarget{target: target{active: initial}, entered: make(chan string, 2), advance: make(chan struct{})}
	ctx, cancel := context.WithTimeout(t.Context(), 8*time.Second)
	done := make(chan error, 1)
	go func() { done <- s.Serve(ctx, host) }()
	defer func() {
		cancel()
		close(host.advance)
		if err := <-done; err != nil {
			t.Error(err)
		}
	}()
	send := func(op string) <-chan error {
		result := make(chan error, 1)
		go func() {
			_, err := Command(ctx, dir, op)
			result <- err
		}()
		return result
	}
	expect := func(op string) {
		t.Helper()
		select {
		case <-ctx.Done():
			t.Fatal(ctx.Err())
		case got := <-host.entered:
			if got != op {
				t.Fatalf("got %q, want %q", got, op)
			}
		}
	}
	reloading := send("reload")
	expect("reload")
	save(t, exe, "B")
	upgrading := send("upgrade")
	select {
	case err := <-upgrading:
		t.Fatal("program switch did not wait for the config save", err)
	case <-time.After(100 * time.Millisecond):
	}
	host.advance <- struct{}{}
	if err := <-reloading; err != nil {
		t.Fatal(err)
	}
	expect("upgrade")
	if _, err := Command(ctx, dir, "rollback"); err == nil || !strings.Contains(err.Error(), "正在更新") {
		t.Fatal("a second program switch must not be queued", err)
	}
	host.advance <- struct{}{}
	if err := <-upgrading; err != nil {
		t.Fatal(err)
	}
	if st, err := Command(ctx, dir, "status"); err != nil || st.Current.SHA256 == initial.Digest || !st.Rollback {
		t.Fatal(st, err)
	}
}

func TestDisconnectedCLIWithdrawsPendingRollback(t *testing.T) {
	q := controlQueue{requests: make(chan request)}
	client, server := net.Pipe()
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	done := make(chan struct{})
	go func() {
		defer close(done)
		q.handle(ctx, server)
	}()
	if _, err := client.Write([]byte(`"rollback"`)); err != nil {
		t.Fatal(err)
	}
	client.Close()
	// No receiver is ready yet. A disconnected request must release the
	// switch slot without waiting for a future receiver to run it.
	select {
	case <-time.After(3 * time.Second):
		t.Fatal("abandoned rollback is still queued")
	case <-done:
	}
	if !q.switching.TryLock() {
		t.Fatal("switch slot was not released")
	}
	q.switching.Unlock()
}

func TestSaveAndUpgrade(t *testing.T) {
	dir := t.TempDir()
	cfg, exe := filepath.Join(dir, "cfg"), filepath.Join(dir, "program")
	save(t, cfg, "first")
	save(t, exe, "A")
	s, err := Open(dir, cfg, exe, exe)
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	if dup, err := Open(dir, cfg, exe, exe); err == nil {
		dup.Close()
		t.Fatal("two launchers in one directory")
	}
	start := s.Initial()
	ctx, cancel := context.WithTimeout(t.Context(), 16*time.Second)
	done := make(chan error, 1)
	go func() { done <- s.Serve(ctx, &target{active: start}) }()
	defer func() {
		cancel()
		if err := <-done; err != nil {
			t.Error(err)
		}
	}()
	do := func(op string, wantErr bool) Status {
		t.Helper()
		status, err := Command(ctx, dir, op)
		if (err != nil) != wantErr {
			t.Fatalf("%s -> %+v, %v", op, status, err)
		}
		return status
	}
	wait := func(match func(Status) bool) Status {
		t.Helper()
		for {
			st := do("status", false)
			if match(st) {
				return st
			}
			time.Sleep(40 * time.Millisecond)
		}
	}
	do("run", true)
	do("rollback", true)
	if a := do("reload", false); a.Current.SHA256 != start.Digest || a.Current.Version != "first" || a.Rollback {
		t.Fatal(a)
	}
	save(t, exe, "B")
	save(t, cfg, "second")
	st := wait(func(s Status) bool { return s.Current.Version == "second" })
	if st.Current.SHA256 != start.Digest {
		t.Fatal("a config save must never install code")
	}
	b := do("upgrade", false)
	if b.Current.SHA256 == start.Digest || !b.Rollback {
		t.Fatal(b)
	}
	do("upgrade", false) // same bits cannot displace the rollback slot
	save(t, cfg, "broken")
	wait(func(s Status) bool { return s.ConfigError != "" })
	save(t, exe, "C")
	if failed := do("upgrade", true); failed.Current != b.Current || !failed.Rollback {
		t.Fatal(failed)
	}
	save(t, cfg, "")
	if failed := do("reload", true); failed.Current != b.Current {
		t.Fatal(failed)
	}
	save(t, cfg, "fixed")
	wait(func(s Status) bool { return s.ConfigError == "" && s.Current.Version == "fixed" })
	if a := do("rollback", false); a.Current.SHA256 != start.Digest || a.Current.Version != "fixed" {
		t.Fatal(a)
	}
	if a := do("rollback", false); a.Current.SHA256 != b.Current.SHA256 {
		t.Fatal(a)
	}
	do("upgrade", false)
	if _, err := os.Stat(start.path); !os.IsNotExist(err) {
		t.Fatal("unreferenced image was not retired", err)
	}
}

func TestPinnedImageAndProcess(t *testing.T) {
	dir := t.TempDir()
	exe, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	img, err := snapshot(dir, exe)
	if err != nil {
		t.Fatal(err)
	}
	p, err := Start(img, &echo{})
	img.release() // the last slot went away before the worker finished
	if err != nil {
		t.Fatal(err)
	}
	defer p.Stop()
	if _, err := os.Stat(img.path); err != nil {
		t.Fatal("an active worker may still need a hook", err)
	}
	ctx, cancel := context.WithTimeout(t.Context(), 10*time.Second)
	defer cancel()
	var reply string
	if err := p.Check(ctx, "ok", &reply); err != nil || reply != "reply:ok" {
		t.Fatal(reply, err)
	}
	short, stop := context.WithTimeout(ctx, 25*time.Millisecond)
	defer stop()
	if err := p.Check(short, "wait", new(string)); !errors.Is(err, context.DeadlineExceeded) {
		t.Fatal(err)
	}
	p.Stop()
	if _, err := os.Stat(img.path); !os.IsNotExist(err) {
		t.Fatal("unused image not deleted", err)
	}
}

func TestPrivateDirectoryAndProgram(t *testing.T) {
	dir := t.TempDir()
	exe := filepath.Join(dir, "program")
	save(t, exe, "test")
	// POSIX mode checks have a separate Windows ACL counterpart in localproc.
	if runtime.GOOS != "windows" {
		for _, mode := range []os.FileMode{0600, 0770, 0702} {
			if err := os.Chmod(exe, mode); err != nil {
				t.Fatal(err)
			}
			if _, err := snapshot(dir, exe); err == nil {
				t.Errorf("accepted %o", mode)
			}
		}
	}
	if err := os.Symlink(t.TempDir(), filepath.Join(dir, ".node-update")); err != nil {
		t.Fatal(err)
	}
	if _, err := root(dir, true); err == nil || !strings.Contains(err.Error(), "本人") {
		t.Fatal("followed a symlink for the control directory")
	}
}
