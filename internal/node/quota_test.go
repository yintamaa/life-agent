package node

import (
	"encoding/json"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/yintamaa/life-agent/pkg/agent"
)

func TestQuotaGrantAndConcurrentRead(t *testing.T) {
	ctx := t.Context()
	dir := t.TempDir()
	t.Setenv("PATH", dir)
	t.Setenv("HOME", dir)
	bin := filepath.Join(dir, "codex")
	if err := os.WriteFile(bin, []byte(`#!/bin/sh
case "$*" in
  --version) echo 'codex-cli 0.179.0';;
  'login status') exit 0;;
  app-server)
    echo once >> "$0.calls"
    read -r init; echo '{"id":1,"result":{}}'
    read -r ready; read -r req
    while [ ! -f "$0.resume" ]; do /bin/sleep 0.02; done
    echo '{"id":2,"result":{"rateLimits":{"primary":{"usedPercent":45,"windowDurationMins":300}}}}';;
  *) exit 1;;
esac
`), 0700); err != nil {
		t.Fatal(err)
	}
	n, err := New(Config{Name: "local", DataDir: dir, Workspaces: []Workspace{{Name: "repo", Path: t.TempDir()}}}, nil, "")
	if err != nil {
		t.Fatal(err)
	}
	key := discoveredTool(t, n.Info(ctx), "codex").Keys["repo"]
	if got := n.Quota(ctx, "codex"); got.Status != "detected" {
		t.Fatal(got)
	}
	if _, err := n.ChangeTool(ctx, "repo", "codex", "enable", key); err != nil {
		t.Fatal(err)
	}
	ch := make(chan agent.Quota, 2)
	for range 2 {
		go func() { ch <- n.Quota(ctx, "codex") }()
	}
	deadline := time.Now().Add(5 * time.Second)
	for {
		if _, err := os.Stat(bin + ".calls"); err == nil {
			break
		}
		if time.Now().After(deadline) {
			t.Fatal("did not read enabled adapter")
		}
		time.Sleep(10 * time.Millisecond)
	}
	if _, err := n.ChangeTool(ctx, "repo", "codex", "disable", key); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(bin+".resume", nil, 0600); err != nil {
		t.Fatal(err)
	}
	for range 2 {
		if got := <-ch; got.Status == "ok" || len(got.Windows) != 0 {
			t.Fatal("returned revoked quota", got)
		}
	}
	calls, err := os.ReadFile(bin + ".calls")
	if err != nil || string(calls) != "once\n" {
		t.Fatalf("expected one read: %s %v", calls, err)
	}
	if _, err := n.ChangeTool(ctx, "repo", "codex", "enable", key); err != nil {
		t.Fatal(err)
	}
	client := &Client{local: true, node: n}
	n.SetHub(client)
	if got := client.readLocalQuota(ctx, "codex"); got.Status != "ok" || len(got.Windows) != 1 || *got.Windows[0].Remaining != 55 {
		t.Fatal("grant recovery", got)
	}
	if len(client.localReadings(ctx)) != 1 {
		t.Fatal("no reading for the same local tool")
	}
	change := func(action string) {
		t.Helper()
		params, _ := json.Marshal(LocalRequest{Workspace: "repo", Runtime: "codex", Action: action, Key: key})
		if _, err := client.handleLocal(ctx, Frame{Method: "local_tool", Params: params}); err != nil {
			t.Fatal(err)
		}
	}
	change("disable")
	change("enable")
	if len(client.localReadings(ctx)) != 0 {
		t.Fatal("reused a reading after the previous grant was revoked")
	}
	n.SetHub(&Client{})
	if got := n.Quota(ctx, "codex"); got.Status != "detected" {
		t.Fatal("remote inherited project grant", got)
	}
}

func TestQuotaStatus(t *testing.T) {
	info := Info{Runtimes: []RuntimeInfo{{Name: "codex"}, {Name: "claude-code", Quota: "ready", Error: "private"}, {Name: "t3", Quota: "unsupported"}},
		Tools: []ToolInfo{{Name: "agy", State: "disabled"}, {Name: "traecli", State: "wrong_cli"}}}
	for name, want := range map[string]string{"codex": "upgrade", "claude-code": "unverified", "t3": "unsupported", "agy": "disabled", "traecli": "wrong_cli", "other": "unavailable"} {
		if got := info.QuotaStatus(name); got != want {
			t.Fatalf("%s = %s, want %s", name, got, want)
		}
	}
}
