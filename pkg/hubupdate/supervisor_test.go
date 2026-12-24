package hubupdate

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"
)

// Exercise the installed process boundary and descriptor handoff. A failed
// candidate must exit before rollback starts, even if it got past preflight.
func TestMain(m *testing.M) {
	if len(os.Args) == 2 && os.Args[1] == WorkerArg {
		if err := RunWorker(func(ctx context.Context, w *Worker) error {
			w.Entry = "test-entry"
			if w.Role == Check {
				if os.Remove(w.Config+".missing") == nil {
					w.Entry = ""
				}
				if _, err := os.Stat(w.Config + ".invalid"); err == nil {
					return errors.New("incompatible")
				}
				return w.Ready()
			}
			if w.Role == Hub {
				w.BeforeUpgrade = func() error {
					if os.Remove(w.Config+".busy") == nil {
						return errors.New("busy")
					}
					return nil
				}
				if os.Remove(w.Config+".fail") == nil {
					return errors.New("failed after preflight")
				}
				server := &http.Server{Handler: http.HandlerFunc(func(rw http.ResponseWriter, r *http.Request) { fmt.Fprint(rw, os.Getpid()) })}
				go server.Serve(w.HTTP)
				defer server.Close()
			}
			if err := w.Ready(); err != nil {
				return err
			}
			<-ctx.Done()
			return nil
		}); err != nil {
			os.Exit(1)
		}
		os.Exit(0)
	}
	os.Exit(m.Run())
}

func TestSwapKeepsNodeAndSocket(t *testing.T) {
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	dir := t.TempDir()
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer ln.Close()
	exe, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	cfg := filepath.Join(dir, "config")
	done := make(chan error, 1)
	go func() {
		done <- Supervise(ctx, ln.(*net.TCPListener), Options{Executable: exe, DataDir: dir, Config: cfg, NodeEnabled: true})
	}()
	get := func() Status {
		t.Helper()
		end := time.Now().Add(15 * time.Second)
		for time.Now().Before(end) {
			select {
			case err := <-done:
				t.Fatalf("supervisor exited: %v", err)
			default:
			}
			if st, err := Command(ctx, dir, "status"); err == nil {
				return st
			}
			time.Sleep(10 * time.Millisecond)
		}
		t.Fatal("not ready")
		return Status{}
	}
	first := get()
	if first.Node == nil || first.Hub == nil || first.Hub.PID == first.Node.PID || first.Supervisor == first.Hub.PID {
		t.Fatal(first)
	}
	check := func(st Status) {
		t.Helper()
		if st.Node == nil || st.Hub == nil || *st.Node != *first.Node || st.Address != first.Address {
			t.Fatal(st)
		}
		cl := http.Client{Timeout: 3 * time.Second}
		resp, err := cl.Get("http://" + first.Address)
		if err != nil {
			t.Fatal(err)
		}
		defer resp.Body.Close()
		body, err := io.ReadAll(resp.Body)
		if err != nil || string(body) != strconv.Itoa(st.Hub.PID) {
			t.Fatal(string(body), err)
		}
	}
	check(first)
	if err := os.WriteFile(cfg+".invalid", nil, 0600); err != nil {
		t.Fatal(err)
	}
	failed, err := Command(ctx, dir, "upgrade")
	if err == nil || !strings.Contains(err.Error(), "incompatible") || failed.Hub == nil || *failed.Hub != *first.Hub {
		t.Fatal(failed, err)
	}
	check(failed)
	os.Remove(cfg + ".invalid")
	if err := os.WriteFile(cfg+".missing", nil, 0600); err != nil {
		t.Fatal(err)
	}
	incomplete, err := Command(ctx, dir, "upgrade")
	if err == nil || incomplete.Hub == nil || *incomplete.Hub != *first.Hub {
		t.Fatal(incomplete, err)
	}
	check(incomplete)
	if err := os.WriteFile(cfg+".busy", nil, 0600); err != nil {
		t.Fatal(err)
	}
	busy, err := Command(ctx, dir, "upgrade")
	if err == nil || busy.Hub == nil || *busy.Hub != *first.Hub {
		t.Fatal(busy, err)
	}
	check(busy)
	if err := os.WriteFile(cfg+".fail", nil, 0600); err != nil {
		t.Fatal(err)
	}
	recovered, err := Command(ctx, dir, "upgrade")
	if err == nil || recovered.Hub == nil || *recovered.Hub == *first.Hub {
		t.Fatal(recovered, err)
	}
	check(recovered)
	for _, op := range []string{"upgrade", "rollback"} {
		next, err := Command(ctx, dir, op)
		if err != nil || !next.Rollback || *next.Hub == *recovered.Hub {
			t.Fatal(op, next, err)
		}
		check(next)
		recovered = next
	}
	// Repeated exits must not loop forever or take the Node down with them.
	// The first exit retries the current image, the second consumes the
	// rollback image and the third waits for an explicit repair.
	crash := func(st Status) Status {
		t.Helper()
		proc, err := os.FindProcess(st.Hub.PID)
		if err != nil {
			t.Fatal(err)
		}
		defer proc.Release()
		if err := proc.Kill(); err != nil {
			t.Fatal(err)
		}
		for end := time.Now().Add(12 * time.Second); time.Now().Before(end); {
			next := get()
			if next.Hub == nil || next.Hub.PID != st.Hub.PID {
				return next
			}
			time.Sleep(20 * time.Millisecond)
		}
		t.Fatal("supervisor did not observe Hub exit")
		return Status{}
	}
	retried := crash(recovered)
	check(retried)
	fallback := crash(retried)
	check(fallback)
	if !retried.Rollback || fallback.Rollback {
		t.Fatal("unexpected rollback availability", retried, fallback)
	}
	offline := crash(fallback)
	if offline.Hub != nil || offline.Node == nil || *offline.Node != *first.Node || offline.Address != first.Address {
		t.Fatal("expected only the Hub to be offline", offline)
	}
	repaired, err := Command(ctx, dir, "upgrade")
	if err != nil {
		t.Fatal(err)
	}
	check(repaired)
	cancel()
	select {
	case err := <-done:
		if err != nil {
			t.Fatal(err)
		}
	case <-time.After(12 * time.Second):
		t.Fatal("shutdown timeout")
	}
	if _, err := Command(t.Context(), dir, "status"); err == nil {
		t.Fatal("retained control socket")
	}
}

// The worker checks the request once. A late refusal must survive a retry.
func TestPendingPrepare(t *testing.T) {
	in, out, err := os.Pipe()
	if err != nil {
		t.Fatal(err)
	}
	defer in.Close()
	defer out.Close()
	requests := new(bytes.Buffer)
	c := &child{in: nopCloser{requests}, out: in}
	if !errors.Is(c.prepareWithin(time.Millisecond), os.ErrDeadlineExceeded) {
		t.Fatal("missing timeout")
	}
	if _, err := fmt.Fprintln(out, `"busy"`); err != nil {
		t.Fatal(err)
	}
	if err := c.prepareWithin(3 * time.Second); err == nil || err.Error() != "busy" || strings.Count(requests.String(), "prepare") != 1 {
		t.Fatal("lost refusal or repeated prepare", err, requests)
	}
	if _, err := fmt.Fprintln(out, `""`); err != nil {
		t.Fatal(err)
	}
	if err := c.prepareWithin(3 * time.Second); err != nil || strings.Count(requests.String(), "prepare") != 2 {
		t.Fatal("retry after refusal", err, requests)
	}
}

type nopCloser struct{ io.Writer }

func (nopCloser) Close() error { return nil }
