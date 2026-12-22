package work

import (
	"context"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"slices"
	"testing"
	"time"

	"github.com/yintamaa/life-agent/internal/node"
	"github.com/yintamaa/life-agent/internal/store"
	"github.com/yintamaa/life-agent/internal/triage"
	"github.com/yintamaa/life-agent/pkg/agent"
)

func TestQuotaCarryOnlyOnLocalLink(t *testing.T) {
	m := New(nil)
	info := node.Info{Name: "desktop", Runtimes: []node.RuntimeInfo{{Name: "codex", Quota: "ready"}}}
	local := &remoteLink{name: info.Name, info: info, local: true}
	network := &remoteLink{name: info.Name, info: info}
	remaining := 50.0
	t0 := time.Now().Add(-time.Minute)
	ok := agent.QuotaReading{Quota: agent.Quota{Runtime: "codex", Status: "ok", Plan: "unrecognized",
		Windows: []agent.QuotaWindow{{Remaining: &remaining}, {Remaining: &remaining, ResetsAt: t0.Unix()}}}, At: t0.UnixMilli()}
	fail := agent.QuotaReading{Quota: agent.Quota{Runtime: "codex", Status: "timeout"}, At: t0.Add(time.Second).UnixMilli()}
	disabled, future := ok, ok
	disabled.Runtime = "agy"
	future.At = time.Now().Add(time.Minute).UnixMilli()
	m.replace(local, ok, fail, disabled, future)
	got := m.QuotaSnapshots(t.Context())
	if len(m.quotas) != 1 || len(got) != 1 || got[0].Status != "timeout" || got[0].At != ok.At ||
		got[0].checked.UnixMilli() != fail.At || got[0].Result == nil || got[0].Result.Plan != "" || len(got[0].Result.Windows) != 1 {
		t.Fatal("incorrect carried readings", got)
	}
	m.replace(network, ok)
	if len(m.quotas) != 0 {
		t.Fatal("accepted network readings")
	}
	m.replace(local, ok)
	m.replace(local)
	if len(m.quotas) != 0 {
		t.Fatal("a reconnect without readings retained an old result")
	}
}

func TestQuotaOverNodeLink(t *testing.T) {
	dir := t.TempDir()
	t.Setenv("PATH", dir)
	t.Setenv("HOME", dir)
	bin := filepath.Join(dir, "codex")
	if err := os.WriteFile(bin, []byte(`#!/bin/sh
case "$*" in
  --version) echo 'codex-cli 0.179.0';;
  'login status') exit 0;;
  app-server)
    read -r init; echo '{"id":1,"result":{}}'
    read -r ready; read -r query
    case "$query" in *account/rateLimits/read*) ;; *) exit 1;; esac
    echo query >> "$0.queries"
    echo '{"id":2,"result":{"rateLimits":{"primary":{"usedPercent":33,"windowDurationMins":300}}}}';;
  *) exit 1;;
esac
`), 0700); err != nil {
		t.Fatal(err)
	}
	tri, _ := triage.New(triage.Config{})
	st, err := store.Open(filepath.Join(dir, "hub.db"), tri)
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	m := New(st)
	defer m.Wait()
	server := httptest.NewServer(http.HandlerFunc(m.ServeNode))
	defer server.Close()
	n, err := node.New(node.Config{Name: "remote", DataDir: dir, Codex: node.RuntimeConfig{Path: bin, Enabled: true},
		Workspaces: []node.Workspace{{Name: "project", Path: t.TempDir()}}}, nil, "")
	if err != nil {
		t.Fatal(err)
	}
	client, err := node.NewClient(server.URL, "", n, filepath.Join(dir, "link"))
	if err != nil {
		t.Fatal(err)
	}
	defer client.Close()
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	go client.Run(ctx)
	waitOnline(t, m, "remote", true)
	if !slices.Contains(m.QuotaTargets(ctx), QuotaTarget{"remote", "codex", "ready"}) {
		t.Fatal(m.QuotaTargets(ctx))
	}
	m.updateQuotas(ctx)
	m.updateQuotas(ctx)
	rows := m.QuotaSnapshots(ctx)
	if len(rows) == 0 || rows[0].At == 0 || rows[0].Result == nil {
		t.Fatal(rows)
	}
	if q := rows[0].Result; q.Status != "ok" || q.Runtime != "codex" ||
		len(q.Windows) != 1 || q.Windows[0].Remaining == nil || *q.Windows[0].Remaining != 67 {
		t.Fatal("wrong quota from remote", q)
	}
	if q := m.Quota(ctx, "remote", "agy"); q.Status != "missing" {
		t.Fatal(q)
	}
	cancel()
	waitOnline(t, m, "remote", false)
	if got := m.QuotaTargets(t.Context()); !slices.Equal(got, []QuotaTarget{{Node: "remote", Status: "offline"}}) {
		t.Fatal(got)
	}
	if offline := m.QuotaSnapshots(t.Context()); len(offline) != 1 || offline[0].Status != "offline" || offline[0].At != rows[0].At {
		t.Fatal(offline)
	}
	if q := m.Quota(t.Context(), "remote", "codex"); q.Status != "offline" || len(q.Windows) != 0 {
		t.Fatal("stale answer", q)
	}
	// An old node with the same name must not be asked for unsupported RPCs.
	old := &remoteLink{name: "remote", info: node.Info{Runtimes: []node.RuntimeInfo{{Name: "codex"}}}}
	m.Attach(old)
	if m.QuotaSnapshots(t.Context())[0].Result != nil {
		t.Fatal("reused stale quota")
	}
	if got := m.Quota(t.Context(), "remote", "codex"); got.Status != "upgrade" || old.seq.Load() != 0 {
		t.Fatal("queried old node", got)
	}
	if calls, err := os.ReadFile(bin + ".queries"); err != nil || string(calls) != "query\n" {
		t.Fatal(string(calls), err)
	}
}
