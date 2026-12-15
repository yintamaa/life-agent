package node

import (
	"os"
	"path/filepath"
	"testing"
)

func TestSessionProjects(t *testing.T) {
	base := t.TempDir()
	main := filepath.Join(base, "app")
	meta := filepath.Join(main, ".git", "worktrees", "topic")
	tree := filepath.Join(base, "topic")
	module := filepath.Join(main, "lib")
	for _, path := range []string{meta, filepath.Join(tree, "web"), filepath.Join(main, "src"), module} {
		if err := os.MkdirAll(path, 0700); err != nil {
			t.Fatal(err)
		}
	}
	write := func(path, data string) {
		t.Helper()
		if err := os.WriteFile(path, []byte(data+"\n"), 0600); err != nil {
			t.Fatal(err)
		}
	}
	marker := filepath.Join(tree, ".git")
	write(marker, "gitdir: "+meta)
	write(filepath.Join(meta, "gitdir"), marker)
	write(filepath.Join(module, ".git"), "gitdir: ../.git/modules/lib")
	rows := []OutsideSession{
		{Cwd: main}, {Cwd: filepath.Join(main, "src")}, {Cwd: tree},
		{Cwd: filepath.Join(tree, "web"), State: OutsideStopped}, {Cwd: tree},
		{Cwd: module}, {Cwd: "relative"}, {},
	}
	setSessionProjects(rows)
	for i, want := range []string{main, main, main, main, main, module, "", ""} {
		if got := rows[i].ProjectRoot; got != want {
			t.Errorf("row %d: got %q, want %q", i, got, want)
		}
	}
	write(filepath.Join(meta, "gitdir"), filepath.Join(base, "elsewhere", ".git"))
	if got := sessionProject(tree); got != tree {
		t.Fatalf("stale worktree link grouped under %q", got)
	}
}
