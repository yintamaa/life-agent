package sessionproject

import (
	"os"
	"path/filepath"
	"testing"
)

func TestRoot(t *testing.T) {
	base, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	repo := filepath.Join(base, "src", "app")
	other := filepath.Join(base, "other", "app")
	tree := filepath.Join(base, "topic")
	meta := filepath.Join(repo, ".git", "worktrees", "topic")
	module := filepath.Join(repo, "lib")
	for _, dir := range []string{meta, filepath.Join(tree, "web"), filepath.Join(repo, "src"), module, filepath.Join(other, ".git")} {
		if err := os.MkdirAll(dir, 0700); err != nil {
			t.Fatal(err)
		}
	}
	alias := filepath.Join(base, "alias")
	if err := os.Symlink(base, alias); err != nil {
		t.Skip(err)
	}
	// A link within one repository can lead to a different repository.
	linked := filepath.Join(other, "link")
	if err := os.Symlink(filepath.Join(repo, "src"), linked); err != nil {
		t.Fatal(err)
	}
	write := func(path, data string) {
		t.Helper()
		if err := os.WriteFile(path, []byte(data+"\n"), 0600); err != nil {
			t.Fatal(err)
		}
	}
	marker := filepath.Join(tree, ".git")
	write(marker, "gitdir: "+filepath.Join(alias, "src", "app", ".git", "worktrees", "topic"))
	write(filepath.Join(meta, "gitdir"), filepath.Join(alias, "topic", ".git"))
	write(filepath.Join(module, ".git"), "gitdir: ../.git/modules/lib")

	var projects Resolver
	for _, tt := range []struct{ dir, want string }{
		{repo, repo}, {filepath.Join(alias, "src", "app"), repo}, {linked, repo},
		{filepath.Join(tree, "web"), repo}, {filepath.Join(alias, "topic"), repo},
		{other, other}, {module, module}, {base, base}, {alias, base},
		{filepath.Join(base, "missing"), ""}, {"relative", ""}, {"", ""},
	} {
		if got := projects.Root(tt.dir); got != tt.want {
			t.Errorf("Root(%q) = %q, want %q", tt.dir, got, tt.want)
		}
	}
	// An invalid backlink must not survive from an earlier scan.
	write(filepath.Join(meta, "gitdir"), filepath.Join(other, ".git"))
	var next Resolver
	if got := next.Root(tree); got != tree {
		t.Fatalf("unrelated backlink grouped under %q", got)
	}
}

func TestCaseDependsOnFilesystem(t *testing.T) {
	base, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	first := filepath.Join(base, "Site")
	second := filepath.Join(base, "site")
	if err := os.MkdirAll(first, 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(second, 0700); err != nil {
		t.Fatal(err)
	}
	a, err := os.Stat(first)
	if err != nil {
		t.Fatal(err)
	}
	b, err := os.Stat(second)
	if err != nil {
		t.Fatal(err)
	}
	var r Resolver
	if (r.Root(first) == r.Root(second)) != os.SameFile(a, b) {
		t.Fatal("project identity disagrees with the filesystem")
	}
}
