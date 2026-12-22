package node

import (
	"context"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/yintamaa/life-agent/pkg/agent"
	"gopkg.in/yaml.v3"
)

func discoveredTool(t *testing.T, info Info, name string) ToolInfo {
	t.Helper()
	for _, tool := range info.Tools {
		if tool.Name == name {
			return tool
		}
	}
	t.Fatal("missing discovery record", name)
	return ToolInfo{}
}

func TestDiscoverProjectTool(t *testing.T) {
	ctx := t.Context()
	bin := t.TempDir()
	t.Setenv("HOME", t.TempDir())
	t.Setenv("PATH", bin)
	marker := filepath.Join(bin, "calls")
	path := filepath.Join(bin, "t3")
	t.Setenv("CALLS", marker)
	if err := os.WriteFile(path, []byte(`#!/bin/sh
if [ "$*" = "thread start --help" ]; then echo "--json --wait"; exit; fi
echo "$*" >> "$CALLS"
case "$1 $2" in
  "--version ") echo 't3 v0.1.11';;
  "project add") exit 0;;
  "thread list") echo '[{"threadId":"session","status":"idle"}]';;
  "thread start"|"thread send") echo '{"threadId":"session","runId":"turn","status":"completed","reply":"hello"}';;
  *) exit 1;;
esac
`), 0700); err != nil {
		t.Fatal(err)
	}
	var cfg Config
	if err := yaml.Unmarshal([]byte("t3: {}\ncodex: {enabled: false}\nagy: {path: /missing/agy}\n"), &cfg); err != nil {
		t.Fatal(err)
	}
	cfg.Name, cfg.DataDir = "local", t.TempDir()
	cfg.Workspaces = []Workspace{{Name: "one", Path: t.TempDir()}, {Name: "two", Path: t.TempDir()}}
	events := make(chan agent.Event, 20)
	hub := hubFunc(func(_ string, event agent.Event) { events <- event })
	executor, err := New(cfg, hub, "")
	if err != nil {
		t.Fatal(err)
	}
	info := executor.Info(ctx)
	tool := discoveredTool(t, info, "t3")
	key := tool.Keys["one"]
	if len(info.Tools) != 5 || len(info.Runtimes) != 0 || key == "" || tool.State != "detected" ||
		discoveredTool(t, info, "codex").State != "disabled" || discoveredTool(t, info, "agy").State != "missing" {
		t.Fatal(info)
	}
	if _, err := executor.ChangeTool(ctx, "one", "codex", "enable", key); err == nil {
		t.Fatal("overrode disabled runtime")
	}
	if _, err := executor.ChangeTool(ctx, "two", "t3", "enable", key); err == nil {
		t.Fatal("accepted a key from another project")
	}
	if _, err := os.Stat(marker); !os.IsNotExist(err) {
		t.Fatal("discovery started an unapproved command")
	}
	info, err = executor.ChangeTool(ctx, "one", "t3", "enable", key)
	if err != nil || len(info.Runtimes) != 1 || !info.Runtimes[0].Available("one") || info.Runtimes[0].Available("two") {
		t.Fatal(info, err)
	}
	if calls, err := os.ReadFile(marker); err != nil || strings.Contains(string(calls), "project") || strings.Contains(string(calls), "thread") {
		t.Fatal("enable registered a project or sent a message")
	}
	restarted, err := New(cfg, hub, "")
	if err != nil || restarted.runtimeFor(ctx, "t3", "one") == nil {
		t.Fatal("grant lost after restart", err)
	}
	req := TurnReq{TaskID: "test-1", Runtime: "t3", Workspace: "two", Prompt: "hello"}
	if restarted.RunTurn(ctx, req) == nil {
		t.Fatal("ran in another workspace")
	}
	req.Workspace, req.ReadOnly = "one", true
	if restarted.RunTurn(ctx, req) == nil {
		t.Fatal("downgraded read-only access")
	}
	req.ReadOnly = false
	for _, main := range []bool{false, true} {
		req.Main = main
		if err := restarted.RunTurn(ctx, req); err != nil {
			t.Fatal(err)
		}
		var states []string
		for !slices.Contains(states, StateIdle) {
			select {
			case event := <-events:
				if event.Type == EvState {
					states = append(states, event.Text)
				}
				if event.Type == agent.EvSession {
					req.SessionID = event.SessionID
				}
				if event.Text == StateFailed {
					t.Fatal(event)
				}
			case <-time.After(3 * time.Second):
				t.Fatal(states)
			}
		}
		if req.SessionID != "session" {
			t.Fatal(req)
		}
	}
	executor.SetHub(&Client{})
	remote := executor.Info(ctx)
	if len(remote.Runtimes) != 0 || discoveredTool(t, remote, "t3").Keys != nil || executor.runtimeFor(ctx, "t3", "one") != nil {
		t.Fatal("remote hub inherited local access")
	}
	if _, err := restarted.ChangeTool(ctx, "one", "t3", "disable", key); err != nil || restarted.RunTurn(ctx, req) == nil {
		t.Fatal("revocation failed", err)
	}
}

func TestPublicTraeRecovery(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "traecli")
	cfg := Config{Name: "test", DataDir: t.TempDir(), Trae: RuntimeConfig{Path: path}, Workspaces: []Workspace{{Name: "repo", Path: t.TempDir()}}}
	executor, err := New(cfg, nil, "")
	if err != nil {
		t.Fatal(err)
	}
	ctx := t.Context()
	if discoveredTool(t, executor.Info(ctx), "traecli").State != "missing" {
		t.Fatal("missing CLI was accepted")
	}
	wrong := filepath.Join(dir, "coco")
	if err := os.WriteFile(wrong, nil, 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(wrong, path); err != nil {
		t.Fatal(err)
	}
	recheck := func() ToolInfo {
		result, err := executor.ChangeTool(ctx, "repo", "traecli", "refresh", "")
		if err != nil {
			t.Fatal(err)
		}
		return discoveredTool(t, result, "traecli")
	}
	if recheck().State != "wrong_cli" {
		t.Fatal("accepted name collision")
	}
	if err := os.Remove(path); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte("#!/bin/sh\ncase \"$*\" in\n--version) echo 'traecli 0.225.0';;\n'login status') test \"$LOGIN\" = yes;;\n*) exit 1;;\nesac\n"), 0700); err != nil {
		t.Fatal(err)
	}
	key := recheck().Keys["repo"]
	t.Setenv("LOGIN", "no")
	if _, err := executor.ChangeTool(ctx, "repo", "traecli", "enable", key); err == nil || !strings.Contains(err.Error(), "traecli login") {
		t.Fatal(err)
	}
	t.Setenv("LOGIN", "yes")
	cancelled, cancel := context.WithCancel(ctx)
	cancel()
	if _, err := executor.ChangeTool(cancelled, "repo", "traecli", "enable", key); err == nil || len(executor.Info(ctx).Runtimes) != 0 {
		t.Fatal("cancelled grant persisted")
	}
	if _, err := executor.ChangeTool(ctx, "repo", "traecli", "enable", key); err != nil || executor.Models(ctx, "traecli").VerificationRequired {
		t.Fatal(err)
	}
	t.Setenv("LOGIN", "no")
	if !executor.Models(ctx, "traecli").VerificationRequired || executor.RunTurn(ctx, TurnReq{TaskID: "turn", Runtime: "traecli", Workspace: "repo"}) == nil {
		t.Fatal("accepted expired login")
	}
	if err := os.WriteFile(path, []byte("#!/bin/sh\nexit 0\n"), 0700); err != nil {
		t.Fatal(err)
	}
	if _, err := executor.ProjectModels(ctx, "traecli", "repo"); err == nil || len(executor.Info(ctx).Runtimes) != 0 {
		t.Fatal("catalog retained the previous executable's authorization")
	}
}

func TestQueuedToolRevocation(t *testing.T) {
	bin := t.TempDir()
	path := filepath.Join(bin, "t3")
	if err := os.WriteFile(path, []byte("#!/bin/sh\nif [ \"$1\" = --version ]; then echo 't3 v1.0.0'; elif [ \"$*\" = \"thread start --help\" ]; then echo '--json --wait'; else echo started > \"$0.ran\"; fi\n"), 0700); err != nil {
		t.Fatal(err)
	}
	cfg := Config{Name: "local", MaxConcurrent: 1, DataDir: t.TempDir(), T3: RuntimeConfig{Path: path},
		Workspaces: []Workspace{{Name: "repo", Path: t.TempDir()}}}
	events := make(chan agent.Event, 4)
	executor, err := New(cfg, hubFunc(func(_ string, event agent.Event) { events <- event }), "")
	if err != nil {
		t.Fatal(err)
	}
	ctx := t.Context()
	key := discoveredTool(t, executor.Info(ctx), "t3").Keys["repo"]
	if _, err := executor.ChangeTool(ctx, "repo", "t3", "enable", key); err != nil {
		t.Fatal(err)
	}
	ticket, _ := executor.workers.Reserve()
	if err := executor.RunTurn(ctx, TurnReq{TaskID: "queued", Runtime: "t3", Workspace: "repo"}); err != nil {
		t.Fatal(err)
	}
	if _, err := executor.ChangeTool(ctx, "repo", "t3", "disable", key); err != nil {
		t.Fatal(err)
	}
	ticket.Release()
	select {
	case event := <-events:
		if event.Type != EvState || event.Text != StateFailed || !strings.Contains(event.Input, "授权") {
			t.Fatal(event)
		}
	case <-time.After(3 * time.Second):
		t.Fatal("no terminal state after revocation")
	}
	if _, err := os.Stat(path + ".ran"); !os.IsNotExist(err) {
		t.Fatal("queued execution ran after revocation")
	}
}

func TestConfiguredToolRequiresVerification(t *testing.T) {
	path := filepath.Join(t.TempDir(), "codex")
	if err := os.WriteFile(path, []byte(`#!/bin/sh
case "$*" in
  --version) echo 'codex-cli 0.179.0';;
  "login status") test "$SIGNED_IN" = yes;;
  *) exit 1;;
esac
`), 0700); err != nil {
		t.Fatal(err)
	}
	cfg := Config{Name: "local", DataDir: t.TempDir(), Codex: RuntimeConfig{Enabled: true, Path: path},
		Workspaces: []Workspace{{Name: "repo", Path: t.TempDir()}}}
	n, err := New(cfg, nil, "")
	if err != nil {
		t.Fatal(err)
	}
	ctx := t.Context()
	t.Setenv("SIGNED_IN", "no")
	if n.runtimeFor(ctx, "codex", "repo") != nil || n.Info(ctx).Runtimes[0].Error == "" {
		t.Fatal("explicit configuration bypassed verification")
	}
	for _, login := range []string{"yes", "no"} {
		t.Setenv("SIGNED_IN", login)
		info, err := n.ChangeTool(ctx, "", "", "refresh", "")
		ready := login == "yes"
		if err != nil || info.Runtimes[0].Available("repo") != ready || (n.runtimeFor(ctx, "codex", "repo") != nil) != ready {
			t.Fatalf("login=%s, runtime not rechecked: %+v %v", login, info.Runtimes, err)
		}
	}
}
