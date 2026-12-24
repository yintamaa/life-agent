package main

import (
	"bytes"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"syscall"
	"testing"

	"github.com/yintamaa/life-agent/internal/config"
	"github.com/yintamaa/life-agent/internal/node"
	"github.com/yintamaa/life-agent/internal/store"
	"github.com/yintamaa/life-agent/internal/triage"
	"github.com/yintamaa/life-agent/internal/work"
)

func TestPrepare(t *testing.T) {
	dir := t.TempDir()
	t.Chdir(dir)
	run := func(args ...string) {
		t.Helper()
		if err := exec.Command("git", args...).Run(); err != nil {
			t.Fatal(err)
		}
	}
	run("init", "-q")
	run("-c", "user.name=Test", "-c", "user.email=test@example.org", "commit", "--allow-empty", "-qm", "initial")
	if err := os.WriteFile("codex", []byte("exit 1"), 0700); err != nil {
		t.Fatal(err)
	}
	t.Setenv("PATH", dir+string(os.PathListSeparator)+os.Getenv("PATH"))
	if err := prepare("codex", ""); err != nil {
		t.Fatal(err)
	}
	c, err := config.Load("config.yaml")
	if err != nil {
		t.Fatal(err)
	}
	if !c.Node.Enabled || !c.Node.Codex.Enabled || c.Node.Claude.Enabled || c.Node.Agy.Enabled || !defaultLocalOutside(c.Node.Outside) || !c.Node.Workspaces[0].Worktree || c.Node.Codex.Path != filepath.Join(dir, "codex") {
		t.Fatal("unexpected access")
	}
	if err := prepare("codex", ""); err == nil {
		t.Fatal("replaced existing config")
	}
	before, _ := os.ReadFile("config.yaml")
	if err := prepare("", ""); err != nil {
		t.Fatal(err)
	}
	after, _ := os.ReadFile("config.yaml")
	if string(before) != string(after) {
		t.Fatal("existing file changed")
	}
}

func defaultLocalOutside(o node.OutsideConfig) bool {
	return !o.Disabled && !o.LiveOnly && o.Control && o.LocalOnly
}

func TestBlankConfigEnablesOutsideWithoutTaskGrants(t *testing.T) {
	blankStart(t)
	c, err := config.Load("config.yaml")
	if err != nil {
		t.Fatal(err)
	}
	n := c.Node
	if !n.Enabled || n.Name != "local" || !defaultLocalOutside(n.Outside) ||
		n.Codex.Enabled || n.Claude.Enabled || n.T3.Enabled || n.Trae.Enabled || n.Agy.Enabled || len(n.Workspaces) > 0 {
		t.Fatal("default node should allow local history and supported controls without task grants")
	}
}

func TestSourceStart(t *testing.T) {
	base, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	project := filepath.Join(base, "项目 #1: 测试")
	if err := os.Mkdir(project, 0700); err != nil {
		t.Fatal(err)
	}
	t.Chdir(project)
	t.Setenv("HOME", base)
	t.Setenv("GIT_CONFIG_NOSYSTEM", "1")
	git := func(args ...string) {
		t.Helper()
		if err := exec.Command("git", args...).Run(); err != nil {
			t.Fatal(err)
		}
	}
	for _, step := range []string{"non-repo", "unborn", "home", "subdirectory"} {
		switch step {
		case "unborn":
			git("init", "-q")
		case "home":
			git("-c", "user.name=Test", "-c", "user.email=test@example.org", "commit", "--allow-empty", "-qm", "initial")
			t.Setenv("HOME", project)
		case "subdirectory":
			t.Setenv("HOME", base)
			if err := os.Mkdir("nested", 0700); err != nil {
				t.Fatal(err)
			}
			t.Chdir("nested")
		}
		if err := prepareLocal("", "", "", true); err == nil {
			t.Fatal("accepted", step)
		}
		if _, err := os.Lstat("config.yaml"); !os.IsNotExist(err) {
			t.Fatal("left partial configuration")
		}
	}
	t.Chdir(project)
	bin := t.TempDir()
	t.Setenv("PATH", bin+string(os.PathListSeparator)+os.Getenv("PATH"))
	for _, name := range []string{"codex", "claude", "agy", "t3", "traecli"} {
		path := filepath.Join(bin, name)
		if err := os.WriteFile(path, []byte(`#!/bin/sh
case "${0##*/} $*" in
  'codex --version') echo 'codex-cli 0.179.0';;
  'codex login status') test "$SIGNED_IN" = yes;;
  'claude --version') echo '2.1.322 (Claude Code)';;
  'claude auth status --json') echo '{"loggedIn":true}';;
  *' --version') echo 'wrong program';;
  *) echo attempted > "$0.unexpected";exit 1;;
esac
`), 0700); err != nil {
			t.Fatal(err)
		}
	}
	if err := prepareLocal("", "", "", true); err != nil {
		t.Fatal(err)
	}
	c, err := config.Load("config.yaml")
	if err != nil {
		t.Fatal(err)
	}
	if !c.Node.Enabled || c.Node.Name != "local" || len(c.Node.Workspaces) != 1 || c.Listen != "127.0.0.1:7788" || !defaultLocalOutside(c.Node.Outside) || c.Node.Codex.Enabled || c.Node.Claude.Enabled || c.Feishu.Enabled {
		t.Fatal("unexpected source access")
	}
	ws := c.Node.Workspaces[0]
	if ws.Path != project || ws.Name != filepath.Base(project) || !ws.Worktree || len(ws.LocalTools) != 5 || len(c.Agents) != 5 || c.Agents[0].Workspace != ws.Name || c.Assistant.Agent != "" {
		t.Fatalf("incorrect first-run binding: %+v", ws)
	}
	if info, err := os.Stat("config.yaml"); err != nil || info.Mode().Perm() != 0600 {
		t.Fatal("config permissions", err)
	}
	before, err := os.ReadFile("config.yaml")
	if err != nil {
		t.Fatal(err)
	}
	if err := prepareLocal("", "", "", true); err != nil {
		t.Fatal(err)
	}
	if after, err := os.ReadFile("config.yaml"); err != nil || !bytes.Equal(after, before) {
		t.Fatal("restart rewrote configuration")
	}
	if err := prepareLocal("", project, "", true); err == nil {
		t.Fatal("unexpected project change")
	}
	c.Node.DataDir = filepath.Join(base, "state")
	c.Node.Workspaces = append(c.Node.Workspaces, node.Workspace{Name: "other", Path: project, Worktree: true, LocalTools: ws.LocalTools})
	newNode := func() *node.Node {
		n, err := node.New(c.Node.Config, nil, "")
		if err != nil {
			t.Fatal(err)
		}
		return n
	}
	ctx := t.Context()
	n := newNode()
	t.Setenv("SIGNED_IN", "no")
	check := func(info node.Info, want string) {
		t.Helper()
		var ready []string
		for _, r := range info.Runtimes {
			if r.Available("other") {
				t.Fatal("inherited first workspace access", r)
			}
			if r.Available(ws.Name) {
				ready = append(ready, r.Name)
			}
		}
		if strings.Join(ready, ",") != want {
			t.Fatal("ready:", ready, "want:", want, info.Runtimes)
		}
	}
	check(n.Info(ctx), "claude-code")
	tri, err := triage.New(c.Triage)
	if err != nil {
		t.Fatal(err)
	}
	db, err := store.Open(filepath.Join(base, "test.db"), tri)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	manager := work.New(db)
	defer manager.Wait()
	manager.Presets = c.Agents
	manager.Attach(work.LocalLink{N: n})
	checkRoster := func(want string) {
		t.Helper()
		var names []string
		for _, preset := range manager.Agents(ctx) {
			if !preset.Available || preset.Workspace != ws.Name {
				t.Fatal("unverified preset", preset)
			}
			names = append(names, preset.Runtime)
		}
		if strings.Join(names, ",") != want {
			t.Fatal("incorrect roster", names)
		}
		primary, ready, reason := manager.AssistantReady(ctx)
		if !ready || primary != "local-"+names[0] {
			t.Fatal("incorrect assistant", primary, ready, reason)
		}
	}
	checkRoster("claude-code")
	t.Setenv("SIGNED_IN", "yes")
	check(n.Info(ctx), "claude-code")
	info, err := n.ChangeTool(ctx, "", "", "refresh", "")
	if err != nil {
		t.Fatal(err)
	}
	check(info, "codex,claude-code")
	checkRoster("codex,claude-code")
	info, err = n.ChangeTool(ctx, ws.Name, "codex", "disable", ws.LocalTools["codex"])
	if err != nil {
		t.Fatal(err)
	}
	check(info, "claude-code")
	checkRoster("claude-code")
	check(newNode().Info(ctx), "claude-code")
	n.SetHub(&node.Client{})
	if info := n.Info(ctx); len(info.Runtimes) > 0 {
		t.Fatal("remote inherited local tools")
	}
	if matches, _ := filepath.Glob(bin + "/*.unexpected"); len(matches) != 0 {
		t.Fatal("unexpected agent command", matches)
	}
}

func TestSourceProjectOverrideSkipsLauncherTools(t *testing.T) {
	launcher, project := t.TempDir(), t.TempDir()
	t.Chdir(launcher)
	for _, args := range [][]string{{"init", "-q"}, {"-c", "user.name=Test", "-c", "user.email=test@example.org", "commit", "--allow-empty", "-qm", "initial"}} {
		cmd := exec.Command("git", args...)
		cmd.Dir = project
		if err := cmd.Run(); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.WriteFile(filepath.Join(launcher, "codex"), []byte("#!/bin/sh\nexit 1\n"), 0700); err != nil {
		t.Fatal(err)
	}
	t.Setenv("PATH", launcher+string(os.PathListSeparator)+os.Getenv("PATH"))
	if err := prepareLocal("", project, "", true); err != nil {
		t.Fatal(err)
	}
	c, err := config.Load("config.yaml")
	if err != nil {
		t.Fatal(err)
	}
	want, err := filepath.EvalSymlinks(project)
	ws := c.Node.Workspaces[0]
	if err != nil || ws.Path != want || ws.LocalTools["codex"] != "" {
		t.Fatalf("project override trusted a launcher tool or used the wrong checkout: %v", err)
	}
}

func TestDesktopRecoveryCommands(t *testing.T) {
	t.Chdir(t.TempDir())
	const existing = "listen: 127.0.0.1:7788\n"
	if err := os.WriteFile("config.yaml", []byte(existing), 0600); err != nil {
		t.Fatal(err)
	}
	want := "./bin/lifeagent -open"
	if runtime.GOOS == "windows" {
		want = `.\bin\lifeagent.exe -open`
	}
	for _, err := range []error{
		prepare("codex", "."),
		prepare("", "."),
		listenError(syscall.EADDRINUSE, "127.0.0.1:7788", "example.yaml", true),
	} {
		if err == nil || !strings.Contains(err.Error(), want) {
			t.Fatal(err)
		}
	}
	if b, err := os.ReadFile("config.yaml"); err != nil || string(b) != existing {
		t.Fatal("existing config changed", err)
	}
}
