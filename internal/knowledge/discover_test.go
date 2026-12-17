package knowledge

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"strings"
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

func TestLibraryCodebase(t *testing.T) {
	var first []string
	for i := 0; i < 100; i++ {
		name := fmt.Sprintf("team/service-%03d", i)
		if i == 1 {
			name = "other/team/service-001"
		}
		first = append(first, fmt.Sprintf(`{"Path":"%s","URL":"https://code.example.org/%s"}`, name, name))
	}
	fixtureCLI(t, "bytedcli", `
case "$*" in
 *"repo list --query team/service- --page 1 "*) data='{"PageNumber":1,"TotalCount":101,"Repositories":[`+strings.Join(first, ",")+`]}';;
 *"repo list --query team/service- --page 2 "*) data='{"PageNumber":2,"TotalCount":101,"Repositories":[{"Path":"team/service-last","URL":"https://code.example.org/team/service-last"}]}';;
 *"repo get team/service-last") data='{"Repository":{"Path":"team/service-last","URL":"https://code.example.org/team/service-last"}}';;
 *"directory list -R team/service-last --path . "*) data='{"revision":"main","entries":[{"Path":"docs","Type":"directory"},{"Path":".env","Type":"normal_file","Size":10}]}';;
 *"directory list -R team/service-last --path docs "*) data='{"revision":"main","entries":[{"Path":"docs/setup.md","Type":"normal_file","Size":10}]}';;
 *"repo file docs/setup.md -R team/service-last --revision main") data='{"file":{"Path":"docs/setup.md","Content":"aGVsbG8=","Encoding":"base64"}}';;
 *) exit 1;;
esac
printf '{"status":"success","data":%s}\n' "$data"
`)
	ctx := context.Background()
	inv, err := Discover(ctx, "https://code.example.org/team/service-*", "codebase")
	if err != nil || len(inv.Members) != 100 || inv.Members[99].Title != "team/service-last" {
		t.Fatal(err, len(inv.Members))
	}
	inv, err = Discover(ctx, "team/service-last", "codebase")
	if err != nil || len(inv.Members) != 1 {
		t.Fatal(inv, err)
	}
	m := inv.Members[0]
	s, err := Fetch(ctx, m.Link, m.Kind)
	if err != nil || len(s.Documents) != 2 || s.Documents[1].Text != "hello" {
		t.Fatal(s, err)
	}
	for _, v := range []string{"*", "team*/repo", "team/*/repo", "team/../other", "/tmp/demo", "https://other.example/a/b", "team/redo?token=demo", "team/repo;pwd"} {
		if _, _, e := Normalize(v, "codebase"); e == nil {
			t.Fatal(v)
		}
	}
}
