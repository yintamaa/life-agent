package node

import (
	"os"
	"path/filepath"
	"reflect"
	"testing"
)

func TestSessionProjects(t *testing.T) {
	base, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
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
	setSessionProjects(rows)
	if got := rows[2].ProjectRoot; got != tree {
		t.Fatalf("stale worktree link grouped under %q", got)
	}
}

func TestSessionProjectsDirectoryAliases(t *testing.T) {
	base, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	projects := filepath.Join(base, "Projects")
	repo := filepath.Join(projects, "site")
	if err := os.MkdirAll(filepath.Join(repo, ".git"), 0700); err != nil {
		t.Fatal(err)
	}
	alias := filepath.Join(base, "via-link")
	if err := os.Symlink(projects, alias); err != nil {
		t.Skip(err)
	}
	configured := Workspace{Name: "site", Path: filepath.Join(alias, "site"), Worktree: true}
	disabled := RuntimeConfig{disabled: true}
	n, err := New(Config{
		Name: "local", DataDir: base,
		Claude: disabled, Codex: disabled, Agy: disabled, T3: disabled, Trae: disabled,
		Workspaces: []Workspace{configured, {Name: "second", Path: repo}},
	}, nil, "")
	if err != nil {
		t.Fatal(err)
	}
	info := n.Info(t.Context())
	if len(info.Workspaces) != 2 || info.Workspaces[0].ProjectRoot != repo || info.Workspaces[1].ProjectRoot != repo {
		t.Fatalf("workspace aliases were not grouped: %+v", info.Workspaces)
	}
	if ws, ok := n.workspace("site"); !ok || !reflect.DeepEqual(ws, configured) || info.Workspaces[0].Path != configured.Path {
		t.Fatal("display grouping changed the configured workspace")
	}
	rows := []OutsideSession{
		{Cwd: repo}, {Cwd: filepath.Join(alias, "site")},
		{Cwd: alias}, {Cwd: projects},
	}
	before := append([]OutsideSession(nil), rows...)
	setSessionProjects(rows, n.cfg.Workspaces...)
	for i, want := range []string{repo, repo, projects, projects} {
		if rows[i].Cwd != before[i].Cwd {
			t.Errorf("changed cwd of row %d", i)
		}
		if root := rows[i].ProjectRoot; root != want {
			t.Errorf("row %d: project = %q, want %q", i, root, want)
		}
	}
}
