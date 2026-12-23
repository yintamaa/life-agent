package node

import (
	"context"
	"errors"
	"net"
	"os"
	"path/filepath"
	"sync"
	"testing"

	"github.com/yintamaa/life-agent/pkg/workspace"
)

func TestLocalWorkspaceIsolation(t *testing.T) {
	t.Setenv("HOME", t.TempDir())
	bin := t.TempDir()
	t.Setenv("PATH", bin)
	if err := os.WriteFile(filepath.Join(bin, "codex"), []byte("#!/bin/sh\ncase \"$1\" in --version) echo 'codex-cli 0.179.0';; login) exit 0;; *) exit 1;; esac\n"), 0700); err != nil {
		t.Fatal(err)
	}
	ctx := t.Context()
	cfg := Config{Name: "local", DataDir: t.TempDir(), Workspaces: []Workspace{{Name: "repo", Path: t.TempDir()}}}
	open := func() (*Node, *Client) {
		n, err := New(cfg, nil, "")
		if err != nil {
			t.Fatal(err)
		}
		c, err := NewLocalClient(n, filepath.Join(cfg.DataDir, "private"), func(context.Context) (net.Conn, error) { return nil, errors.New("offline") })
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { c.Close() })
		return n, c
	}
	n, c := open()
	info := n.Info(ctx)
	key := discoveredTool(t, info, "codex").Keys["repo"]
	if _, err := n.ChangeTool(ctx, "repo", "codex", "enable", key); err != nil {
		t.Fatal(err)
	}
	project, err := workspace.Inspect(ctx, t.TempDir(), false)
	if err != nil {
		t.Fatal(err)
	}
	project.Name = "second"
	var wg sync.WaitGroup
	for range 5 {
		wg.Go(func() {
			if _, err := n.AddWorkspace(ctx, project); err != nil {
				t.Error(err)
			}
			n.Info(ctx)
		})
	}
	wg.Wait()
	info = n.Info(ctx)
	if len(info.Workspaces) != 2 || len(info.Runtimes) != 1 || !info.Runtimes[0].Available("repo") || info.Runtimes[0].Available("second") {
		t.Fatal("project grant leaked", info)
	}
	if _, err = n.ChangeTool(ctx, "second", "codex", "enable", key); err == nil {
		t.Fatal("accepted key from repo")
	}
	if _, err = n.ChangeTool(ctx, "second", "codex", "enable", discoveredTool(t, info, "codex").Keys["second"]); err != nil {
		t.Fatal(err)
	}
	if err = c.Close(); err != nil {
		t.Fatal(err)
	}
	next, _ := open()
	if len(next.Info(ctx).Workspaces) != 2 || next.runtimeFor(ctx, "codex", "second") == nil {
		t.Fatal("failed to restore confirmed project and tool")
	}
	loc := workspace.Location{Path: project.Path, Worktree: true}
	if err := next.RunTurn(ctx, TurnReq{TaskID: "test-123", Workspace: "second", Runtime: "codex", WorkspaceTarget: &loc}); err == nil {
		t.Fatal("accepted changed execution mode")
	}
	next.SetHub(&Client{})
	if next.Info(ctx).LocalWorkspaces || len(next.Info(ctx).Workspaces) != 1 {
		t.Fatal("shared private workspace with a remote Hub")
	}
	if _, err = next.AddWorkspace(ctx, project); err == nil {
		t.Fatal("remote workspace write accepted")
	}
	if len(cfg.Workspaces) != 1 || cfg.Workspaces[0].Name != "repo" {
		t.Fatal("mutated input config")
	}
}

func TestLocalWorkspacePrivateWorker(t *testing.T) {
	ctx := t.Context()
	cfg := Config{Name: "desktop", DataDir: filepath.Join(t.TempDir(), "test #1"), Workspaces: []Workspace{{Name: "repo", Path: t.TempDir()}}}
	p, err := workspace.Inspect(ctx, t.TempDir(), false)
	if err != nil {
		t.Fatal(err)
	}
	p.Name = "other"
	open := func(conf Config, local bool) *Node {
		t.Helper()
		c := &Client{local: local}
		n, err := New(conf, c, "")
		if err != nil {
			t.Fatal(err)
		}
		c.node = n
		return n
	}
	t.Setenv("PATH", t.TempDir())
	n := open(cfg, true)
	if len(n.workspaces()) != 1 {
		t.Fatal("unexpected initial workspace")
	}
	if _, err := n.AddWorkspace(ctx, p); err != nil {
		t.Fatal(err)
	}
	if _, ok := open(cfg, false).workspace(p.Name); ok {
		t.Fatal("remote worker received local grants")
	}
	other := cfg
	other.Name = "other-computer"
	if _, ok := open(other, true).workspace(p.Name); ok {
		t.Fatal("unrelated node received grants")
	}
	w, ok := open(cfg, true).workspace(p.Name)
	if !ok || !w.added || w.Path != p.Path {
		t.Fatalf("lost project after worker replacement: %+v", w)
	}
	other = cfg
	other.Workspaces = []Workspace{{Name: p.Name, Path: cfg.Workspaces[0].Path}}
	if _, err := New(other, &Client{local: true}, ""); err == nil {
		t.Fatal("silently redirected existing sessions")
	}
	if err := os.Rename(p.Path, p.Path+".moved"); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(p.Path+".moved", p.Path); err != nil {
		t.Fatal(err)
	}
	if err := w.checkAdded(ctx); err == nil {
		t.Fatal("project redirected after confirmation")
	}
}

func TestLocalWorkspaceFailedSaveDoesNotPublish(t *testing.T) {
	t.Setenv("PATH", t.TempDir())
	cfg := Config{Name: "local", DataDir: t.TempDir()}
	n, err := New(cfg, &Client{local: true}, "")
	if err != nil {
		t.Fatal(err)
	}
	p, err := workspace.Inspect(t.Context(), t.TempDir(), false)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(t.TempDir(), n.grantDirectory()); err != nil {
		t.Fatal(err)
	}
	if _, err := n.AddWorkspace(t.Context(), p); err == nil || len(n.workspaces()) != 0 {
		t.Fatal("failed save published as a workspace")
	}
	if err := os.Remove(n.grantDirectory()); err != nil {
		t.Fatal(err)
	}
	if _, err := n.AddWorkspace(t.Context(), p); err != nil || len(n.workspaces()) != 1 {
		t.Fatal("unable to retry", err)
	}
}
