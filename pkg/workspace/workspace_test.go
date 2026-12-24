package workspace

import (
	"os"
	"os/exec"
	"path/filepath"
	"testing"
)

func TestCheckFolderAndGitRoot(t *testing.T) {
	home, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	t.Setenv("HOME", home)
	t.Setenv("USERPROFILE", home)
	dir := filepath.Join(home, "项目 #1")
	alias := filepath.Join(home, "link")
	child := filepath.Join(dir, "sub")
	if err := os.MkdirAll(child, 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(dir, alias); err != nil {
		t.Fatal(err)
	}
	for _, bad := range []string{"", ".", "relative", "/", home, filepath.Join(home, "missing"), dir + "\n"} {
		if _, err := Inspect(t.Context(), bad, false); err == nil {
			t.Fatalf("unexpected folder %q", bad)
		}
	}
	p, err := Inspect(t.Context(), alias, false)
	if err != nil || p.Path != dir || p.Name != "项目 #1" || p.Check(t.Context()) != nil {
		t.Fatal(p, err)
	}
	p.Path = alias
	if p.Check(t.Context()) == nil {
		t.Fatal("accepted unconfirmed alias")
	}
	git := func(args ...string) {
		cmd := exec.Command("git", append([]string{"-C", dir}, args...)...)
		if out, err := cmd.CombinedOutput(); err != nil {
			t.Fatalf("%v %s", err, out)
		}
	}
	git("init", "-q")
	if _, err := Inspect(t.Context(), dir, true); err == nil {
		t.Fatal("no commit")
	}
	git("-c", "user.name=Test", "-c", "user.email=test@example.org", "commit", "--allow-empty", "-qm", "test")
	if _, err := Inspect(t.Context(), child, true); err == nil {
		t.Fatal("nested folder")
	}
	p, err = Inspect(t.Context(), alias, true)
	if err != nil || !p.Matches(dir, true) || p.Matches(dir, false) || p.Matches(child, true) || !(*Location)(nil).Matches(dir, false) {
		t.Fatal(p, err)
	}
	if err = os.Rename(dir, dir+"-moved"); err != nil {
		t.Fatal(err)
	}
	if err = os.Symlink(dir+"-moved", dir); err != nil {
		t.Fatal(err)
	}
	if p.Check(t.Context()) == nil {
		t.Fatal("folder now points elsewhere")
	}
}

func TestProjectName(t *testing.T) {
	for _, name := range []string{"", ".", "..", "../x", "x\\y", "stray ", "\x00", "a\u202eb", "\n"} {
		if ValidName(name) {
			t.Errorf("allowed %q", name)
		}
	}
}
