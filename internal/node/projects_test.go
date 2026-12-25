package node

import (
	"os"
	"path/filepath"
	"sync"
	"testing"

	"github.com/yintamaa/life-agent/pkg/workspace"
)

func projectTestNode(t *testing.T, cfg Config, local bool) *Node {
	t.Helper()
	if err := os.MkdirAll(cfg.DataDir, 0700); err != nil {
		t.Fatal(err)
	}
	c := &Client{local: local}
	n, err := New(cfg, c, "")
	if err != nil {
		t.Fatal(err)
	}
	c.node = n
	return n
}

func TestProjectScopesOnReload(t *testing.T) {
	t.Setenv("PATH", t.TempDir())
	t.Setenv("HOME", t.TempDir())
	ctx := t.Context()
	root, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	plain := filepath.Join(root, "plain")
	git := filepath.Join(root, "git")
	for _, d := range []string{plain, git} {
		if err := os.Mkdir(d, 0700); err != nil {
			t.Fatal(err)
		}
	}
	cfg := Config{Name: "desk", DataDir: filepath.Join(root, "state"), Workspaces: []Workspace{
		{Name: "plain", Path: plain, LocalTools: map[string]string{"codex": "local"}},
		{Name: "git", Path: git, Worktree: true},
	}}
	legacy := projectTestNode(t, cfg, false)
	if legacy.Info(ctx).ProjectFolders {
		t.Fatal("legacy connection can browse")
	}
	if _, err := legacy.BrowseProjects(ctx, ProjectRequest{}); err == nil {
		t.Fatal("legacy connection browsed")
	}
	first := cfg.ForPairedHub("a")
	if first.Workspaces[0].LocalTools != nil || cfg.Workspaces[0].LocalTools["codex"] != "local" {
		t.Fatal("inherited or mutated local pins")
	}
	remote := projectTestNode(t, first, false)
	page, err := remote.BrowseProjects(ctx, ProjectRequest{})
	if err != nil || len(page.Folders) != 2 || !page.Folders[0].Container || page.Folders[1].Path != plain || remote.Info(ctx).LocalWorkspaces {
		t.Fatal(page, err)
	}
	for _, path := range []string{git, root, cfg.DataDir, first.DataDir} {
		if _, err := remote.BrowseProjects(ctx, ProjectRequest{Path: path}); err == nil {
			t.Errorf("opened %q", path)
		}
	}
	// Losing a response and retrying in another tab creates only one registration.
	q := ProjectRequest{Name: "same", Path: page.Folders[0].Path}
	var group sync.WaitGroup
	for range 4 {
		group.Go(func() {
			info, err := remote.RegisterProject(ctx, q, true)
			if err != nil || len(info.Workspaces) != 3 {
				t.Error(err, info.Workspaces)
			}
		})
	}
	group.Wait()
	saved, ok := projectTestNode(t, first, false).workspace("same")
	if !ok || saved.checkAdded(ctx) != nil || saved.scope == nil {
		t.Fatal("valid project not restored")
	}
	for _, peer := range []*Node{projectTestNode(t, cfg.ForPairedHub("b"), false), projectTestNode(t, cfg, true)} {
		if _, ok := peer.workspace("same"); ok {
			t.Error("project crossed Hubs")
		}
		if _, err := peer.RegisterProject(ctx, q, true); err == nil {
			t.Error("another hub could select the private project")
		}
	}
	off := first
	off.ProjectFolders.Disabled = true
	disabled := projectTestNode(t, off, false)
	if _, ok := disabled.workspace("same"); ok || disabled.Info(ctx).ProjectFolders || !disabled.Info(ctx).ProjectDisabled {
		t.Error("retained a revoked project")
	}
	if err := os.Rename(saved.Path, saved.Path+"-original"); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(git, saved.Path); err != nil {
		t.Fatal(err)
	}
	if saved.checkAdded(ctx) == nil {
		t.Error("accepted a replaced path at execution")
	}
	if _, ok := projectTestNode(t, first, false).workspace("same"); ok {
		t.Error("restored a replaced path")
	}
}

func TestProjectBrowserAndNativePickerStaySeparate(t *testing.T) {
	t.Setenv("PATH", t.TempDir())
	t.Setenv("HOME", t.TempDir())
	ctx := t.Context()
	root, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	cfg := Config{Name: "desk", DataDir: t.TempDir(), ProjectFolders: ProjectFolders{Roots: []string{root}}}
	local := projectTestNode(t, cfg, true)
	native, err := workspace.Inspect(ctx, t.TempDir(), false)
	if err != nil {
		t.Fatal(err)
	}
	native.Name = "native"
	if _, err := local.AddWorkspace(ctx, native); err != nil {
		t.Fatal(err)
	}
	if _, err := local.RegisterProject(ctx, ProjectRequest{Path: root, Name: "shared"}, false); err != nil {
		t.Fatal(err)
	}
	if list, err := NewWorkspaceRegistry(cfg.Name, cfg.DataDir).Pending(nil); err != nil || len(list) != 1 || list[0].Name != "native" {
		t.Fatal(list, err)
	}
	if _, ok := projectTestNode(t, cfg, true).workspace("shared"); !ok {
		t.Error("missing authorized selection")
	}
	cfg.ProjectFolders.Roots = []string{filepath.Join(root, "not-mounted")}
	reloaded := projectTestNode(t, cfg, true)
	if _, ok := reloaded.workspace("shared"); ok {
		t.Fatal("directory retained after unsharing")
	}
	if _, ok := reloaded.workspace("native"); !ok {
		t.Fatal("native picker registration disappeared")
	}
	cfg.ProjectFolders.Roots = []string{root}
	if _, ok := projectTestNode(t, cfg, true).workspace("shared"); !ok {
		t.Fatal("no recovery after restoring share")
	}
}
