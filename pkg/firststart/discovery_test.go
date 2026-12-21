package firststart

import (
	"errors"
	"os"
	"path/filepath"
	"testing"
)

func TestPublicToolDiscovery(t *testing.T) {
	home := t.TempDir()
	dir := filepath.Join(home, ".local", "bin")
	t.Setenv("HOME", home)
	t.Setenv("PATH", t.TempDir())
	if err := os.MkdirAll(dir, 0700); err != nil {
		t.Fatal(err)
	}
	tool, err := Select("traecli")
	accept := func(path string) bool { return filepath.Base(path) == "traecli" }
	if err != nil {
		t.Fatal(err)
	}
	for _, alias := range []string{"coco", "traex", "trae", "trae-cn", "marscode"} {
		target := filepath.Join(home, alias)
		if err := os.WriteFile(target, nil, 0700); err != nil {
			t.Fatal(err)
		}
		path := filepath.Join(t.TempDir(), "traecli")
		if err := os.Symlink(target, path); err != nil {
			t.Fatal(err)
		}
		if _, err := tool.Find(path, accept); !errors.Is(err, ErrWrongCLI) {
			t.Fatal(alias, err)
		}
	}
	path := filepath.Join(dir, "traecli")
	if err := os.WriteFile(path, nil, 0700); err != nil {
		t.Fatal(err)
	}
	if got, err := tool.Find("", accept); err != nil || got != path {
		t.Fatal(got, err)
	}
	if _, err := tool.Find(filepath.Join(home, "missing"), accept); err == nil {
		t.Fatal("ignored explicit path")
	}
}

func TestProjectGrantIdentity(t *testing.T) {
	root, dir := t.TempDir(), filepath.Join(t.TempDir(), "access")
	path := filepath.Join(t.TempDir(), "t3")
	if err := os.WriteFile(path, nil, 0700); err != nil {
		t.Fatal(err)
	}
	grant := Grant{Node: "local", Workspace: "project", Root: root, Runtime: "t3", Executable: path}
	key, err := grant.Key()
	if err != nil || grant.Allowed(dir) {
		t.Fatal(key, err)
	}
	if err := grant.Set(dir, key, true); err != nil || !grant.Allowed(dir) {
		t.Fatal(err)
	}
	if info, err := os.Stat(filepath.Join(dir, key)); err != nil || info.Mode().Perm() != 0600 {
		t.Fatal(info, err)
	}
	for _, change := range []func(*Grant){
		func(next *Grant) { next.Root = t.TempDir() },
		func(next *Grant) { next.Root = filepath.Dir(path) },
		func(next *Grant) { next.Worktree = true },
		func(next *Grant) { next.Workspace = "other" },
		func(next *Grant) { next.Node = "remote" },
		func(next *Grant) { next.Runtime = "codex" },
	} {
		next := grant
		change(&next)
		if next.Allowed(dir) || next.Set(dir, key, true) == nil {
			t.Fatal("stale grant accepted", next)
		}
	}
	alias := filepath.Join(t.TempDir(), "access")
	if err := os.Symlink(dir, alias); err != nil {
		t.Fatal(err)
	}
	if grant.Allowed(alias) || grant.Set(alias, key, false) == nil || !grant.Allowed(dir) {
		t.Fatal("followed a symlink")
	}
	if err := os.WriteFile(path, []byte("upgrade"), 0700); err != nil || grant.Allowed(dir) {
		t.Fatal("trusted a replacement", err)
	}
}
