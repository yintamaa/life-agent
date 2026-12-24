package main

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/yintamaa/life-agent/pkg/hubupdate"
	"github.com/yintamaa/life-agent/pkg/nodeupdate"
)

// Exercise the actual host, private link, SQLite, executor and browser API
// without a POSIX shell, installed agent or access to a user's credentials.
func TestDesktopSupervisor(t *testing.T) {
	dir := filepath.Join(t.TempDir(), "小刺 Moki #1 %25")
	if err := os.Mkdir(dir, 0700); err != nil {
		t.Fatal(err)
	}
	t.Setenv("HOME", dir)
	t.Setenv("USERPROFILE", dir)
	t.Setenv("LIFEAGENT_UX_PREVIEW", "")
	cfg := filepath.Join(dir, "config.yaml")
	raw := fmt.Sprintf("listen: 127.0.0.1:0\ndata_dir: %q\npush: {disabled: true}\nnode:\n  enabled: true\n  name: desktop\n  outside: {disabled: true}\n", dir)
	if err := os.WriteFile(cfg, []byte(raw), 0600); err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(t.Context(), 90*time.Second)
	defer cancel()
	done := make(chan error, 1)
	go func() { defer close(done); done <- launch(ctx, cfg, false, false, false) }()
	defer func() {
		cancel()
		select {
		case err := <-done:
			if err != nil {
				t.Error(err)
			}
		case <-time.After(30 * time.Second):
			t.Error("launcher failed to stop")
		}
	}()
	var first hubupdate.Status
	for {
		select {
		case err := <-done:
			t.Fatal("launcher exited", err)
		case <-ctx.Done():
			t.Fatal("launcher timed out")
		case <-time.After(100 * time.Millisecond):
		}
		st, err := hubupdate.Command(ctx, dir, "status")
		if err == nil {
			first = st
			break
		}
	}
	client := http.Client{Timeout: 10 * time.Second}
	defer client.CloseIdleConnections()
	check := func(st hubupdate.Status) {
		t.Helper()
		if st.Hub == nil || st.Node == nil || st.Node.PID != first.Node.PID || st.Address != first.Address {
			t.Fatal(st)
		}
		info, err := nodeupdate.Command(ctx, filepath.Join(dir, "node"), "status")
		if err != nil || info.HostPID != st.Node.PID || info.Current.PID == 0 {
			t.Fatal(info, err)
		}
		req, err := http.NewRequestWithContext(ctx, http.MethodGet, "http://"+st.Address+"/api/this-node", nil)
		if err != nil {
			t.Fatal(err)
		}
		req.Header.Set("Origin", "http://"+st.Address)
		req.Header.Set("X-Lifeagent-Admin", "1")
		resp, err := client.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		defer resp.Body.Close()
		var panel struct{ Active string }
		if err := json.NewDecoder(resp.Body).Decode(&panel); err != nil || panel.Active != "local" {
			t.Fatal(resp.Status, panel, err)
		}
	}
	check(first)
	previous := first.Hub.PID
	for _, op := range []string{"upgrade", "rollback"} {
		st, err := hubupdate.Command(ctx, dir, op)
		if err != nil {
			t.Fatal(op, err)
		}
		check(st)
		if st.Hub.PID == previous {
			t.Fatal("Hub did not change")
		}
		previous = st.Hub.PID
	}
}
