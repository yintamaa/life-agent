package knowledge

import (
	"context"
	"os"
	"path/filepath"
	"testing"
)

func fixtureCLI(t *testing.T, name, script string) {
	t.Helper()
	d := t.TempDir()
	if err := os.WriteFile(filepath.Join(d, name), []byte("#!/bin/sh\nset -eu\n"+script), 0700); err != nil {
		t.Fatal(err)
	}
	t.Setenv("PATH", d)
}

func TestLibraryLarkDirectory(t *testing.T) {
	fixtureCLI(t, "lark-cli", `
case "$*" in *"--as user --format json"*) ;; *) exit 1;; esac
case "$*" in
 *"+node-get"*) data='{"space_id":"123","node_token":"root","obj_type":"docx","has_child":true,"title":"首页"}';;
 *"--parent-node-token root"*"--page-token second"*) data='{"nodes":[{"node_token":"child","obj_type":"docx"},{"node_token":"table","obj_type":"sheet"}]}';;
 *"--parent-node-token root"*) data='{"nodes":[{"node_token":"child","title":"部署","obj_type":"docx","has_child":true}],"has_more":true,"page_token":"second"}';;
 *"--parent-node-token child"*) data='{"nodes":[{"node_token":"nested","obj_type":"docx"},{"node_token":"root","obj_type":"docx","has_child":true}]}';;
 *'"folder_token":"bad"'*) data='{"files":[],"has_more":true}';;
 *'"folder_token":"top"'*) data='{"files":[{"token":"sub","type":"folder"},{"token":"ref","type":"shortcut"}]}';;
 *'"folder_token":"sub"'*) data='{"files":[{"token":"doc","type":"docx","name":"用例"}]}';;
 *"docs +fetch"*) data='{"document":{"content":"# 部署\n蓝绿切换"}}';;
 *) exit 1;;
esac
printf '{"ok":true,"data":%s}\n' "$data"
`)
	ctx := context.Background()
	const root = "https://example.feishu.cn"
	inv, err := Discover(ctx, root+"/wiki/root?from=copy", "lark_dir")
	if err != nil || len(inv.Members) != 3 || inv.Skipped != 1 || inv.Members[2].Link != root+"/wiki/nested" {
		t.Fatal(inv, err)
	}
	inv, err = Discover(ctx, root+"/drive/folder/top", "lark_dir")
	if err != nil || len(inv.Members) != 1 || inv.Skipped != 1 || inv.Members[0].Link != root+"/docx/doc" {
		t.Fatal(inv, err)
	}
	if _, err = Discover(ctx, root+"/drive/folder/bad", "lark_dir"); err == nil {
		t.Fatal("missing cursor silently accepted")
	}
	if _, _, err = Normalize(root+"/drive/folder/top", "lark"); err == nil {
		t.Fatal("folder in single-doc mode")
	}
	snap, err := Fetch(ctx, root+"/wiki/root", "lark")
	if err != nil || len(snap.Documents) != 1 {
		t.Fatal(snap, err)
	}
}

func TestLibraryRetiredSources(t *testing.T) {
	for _, kind := range []string{"codebase", "codebase_repo"} {
		if _, _, err := Normalize("https://example.org/team/repo", kind); err == nil {
			t.Fatal(kind)
		}
	}
}
