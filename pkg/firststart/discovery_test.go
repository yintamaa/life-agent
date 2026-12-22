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

func TestLocalToolBoundToFirstCheckout(t *testing.T) {
	root, bin := t.TempDir(), t.TempDir()
	path := filepath.Join(bin, "codex")
	if err := os.WriteFile(path, []byte("version one"), 0700); err != nil {
		t.Fatal(err)
	}
	g := Grant{Node: "local", Workspace: "repo", Root: root, Worktree: true, Runtime: "codex", Executable: path}
	key, err := g.Key()
	if err != nil {
		t.Fatal(err)
	}
	g.LocalKey = key
	dir := filepath.Join(t.TempDir(), "access")
	if !g.Allowed(dir) {
		t.Fatal("fresh checkout lost its binding")
	}
	for _, enable := range []bool{false, false, true, true} {
		if err := g.Set(dir, key, enable); err != nil || g.Allowed(dir) != enable {
			t.Fatalf("enable=%v: %v", enable, err)
		}
	}
	for _, change := range []func(*Grant){
		func(v *Grant) { v.Node = "remote" }, func(v *Grant) { v.Workspace = "other" },
		func(v *Grant) { v.Root = t.TempDir() }, func(v *Grant) { v.Worktree = false },
		func(v *Grant) { v.Runtime = "agy" },
	} {
		next := g
		change(&next)
		if next.Allowed(dir) {
			t.Fatal("pin not bound to this exact workspace and tool")
		}
	}
	projectTool := filepath.Join(root, "project-tool")
	if err := os.WriteFile(projectTool, []byte("project executable"), 0700); err != nil {
		t.Fatal(err)
	}
	for _, pair := range [][2]string{{path, filepath.Join(root, "from-project")}, {projectTool, filepath.Join(bin, "into-project")}} {
		if err := os.Symlink(pair[0], pair[1]); err != nil {
			t.Fatal(err)
		}
		next := g
		next.Executable = pair[1]
		if _, err := next.Key(); err == nil {
			t.Fatal("accepted tool from checkout")
		}
	}
	alias := filepath.Join(bin, "alias-of-project")
	if err := os.Symlink(root, alias); err != nil {
		t.Fatal(err)
	}
	nextGrant := g
	nextGrant.Executable = filepath.Join(alias, "from-project")
	if _, err := nextGrant.Key(); err == nil {
		t.Fatal("trusted a project symlink through an alias")
	}
	if err := os.WriteFile(path, []byte("replacement command"), 0700); err != nil || g.Allowed(dir) {
		t.Fatal("replacement inherited access", err)
	}
	next, err := g.Key()
	if err != nil || g.Set(dir, next, true) != nil || !g.Allowed(dir) {
		t.Fatal("manual confirmation after update failed", err)
	}
}
