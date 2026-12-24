//go:build windows

package firststart

import (
	"os"
	"path/filepath"
	"testing"
)

func TestWindowsProjectGrant(t *testing.T) {
	dir, root := t.TempDir(), t.TempDir()
	bin := filepath.Join(dir, "node_modules", "tool", "cli.js")
	if err := os.MkdirAll(filepath.Dir(bin), 0700); err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(dir, "codex.cmd")
	if err := os.WriteFile(bin, []byte("v1"), 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte("SET \"_prog=node\"\r\n"+`"%_prog%" "%dp0%\node_modules\tool\cli.js" %*`), 0600); err != nil {
		t.Fatal(err)
	}
	t.Setenv("PATH", dir+";"+os.Getenv("PATH"))
	tool, _ := Select("codex")
	if found, err := tool.Find("", nil); err != nil || found != path {
		t.Fatal(found, err)
	}
	g := Grant{Node: "local", Workspace: "测试", Root: root, Runtime: "codex", Executable: path}
	key, err := g.Key()
	if err != nil {
		t.Fatal(err)
	}
	g.LocalKey = key
	access := t.TempDir()
	if !g.Allowed(access) {
		t.Fatal("missing initial grant")
	}
	if err := os.WriteFile(bin, []byte("updated"), 0600); err != nil {
		t.Fatal(err)
	}
	if g.Allowed(access) {
		t.Fatal("changed npm target reused an earlier grant")
	}
	g.Root = filepath.Dir(bin)
	if _, err := g.Key(); err == nil {
		t.Fatal("permitted a launcher from the project")
	}
}
