package main

import (
	"os"
	"os/exec"
	"path/filepath"
	"testing"

	"github.com/yintamaa/life-agent/internal/config"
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
	if !c.Node.Enabled || !c.Node.Codex.Enabled || c.Node.Claude.Enabled || c.Node.Agy.Enabled || !c.Node.Outside.Disabled || c.Node.Outside.Control || !c.Node.Workspaces[0].Worktree || c.Node.Codex.Path != filepath.Join(dir, "codex") {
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
