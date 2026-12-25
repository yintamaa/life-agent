package workspace

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"testing"
)

func TestProjectBrowserBoundaries(t *testing.T) {
	ctx := t.Context()
	root, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	state := filepath.Join(root, "state")
	managed := filepath.Join(state, "projects")
	outside := t.TempDir()
	for _, path := range []string{managed, filepath.Join(root, ".secret"), filepath.Join(root, "仓库", "src")} {
		if err := os.MkdirAll(path, 0700); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.WriteFile(filepath.Join(root, "file"), []byte("kept"), 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(outside, filepath.Join(root, "alias")); err != nil {
		t.Fatal(err)
	}
	folders := Folders{Roots: []Folder{{Name: "shared", Path: root}, {Name: "new", Path: managed, Container: true}}, Protected: []string{state}}
	page, err := folders.Browse(ctx, "", "")
	if err != nil || len(page.Folders) != 2 || page.Path != "" || folders.Check(managed) == nil {
		t.Fatal(page, err)
	}
	page, err = folders.Browse(ctx, root, "")
	if err != nil || len(page.Folders) != 1 || page.Folders[0].Name != "仓库" || page.Parent != "" {
		t.Fatal(page, err)
	}
	page, err = folders.Browse(ctx, page.Folders[0].Path, "")
	if err != nil || page.Name != "仓库" || page.Parent != root || len(page.Folders) != 1 || page.Folders[0].Name != "src" {
		t.Fatal(page, err)
	}
	for _, path := range []string{".", outside, filepath.Dir(root), root + "-other", state, filepath.Join(root, "STATE"), filepath.Join(root, "alias"), filepath.Join(root, ".secret"), root + string(filepath.Separator) + ".."} {
		if _, err := folders.Browse(ctx, path, ""); err == nil {
			t.Errorf("browsed unavailable folder %q", path)
		}
		if _, err := folders.Create(ctx, path, "child"); err == nil {
			t.Errorf("created in unavailable folder %q", path)
		}
	}
	for _, name := range []string{"", "..", ".", ".git", "file", "仓库", "one/two", "one\\two", " path", "path.", "\n", "a:b", outside} {
		if _, err := folders.Create(ctx, root, name); err == nil {
			t.Errorf("created %q", name)
		}
	}
	p, err := folders.Create(ctx, managed, "first project")
	if err != nil || p != filepath.Join(managed, "first project") || folders.Check(p) != nil {
		t.Fatal(p, err)
	}
	if _, err := folders.Create(ctx, managed, "first project"); err == nil {
		t.Fatal("adopted existing folder")
	}
	if err := os.Rename(p, p+"-old"); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(outside, p); err != nil {
		t.Fatal(err)
	}
	if folders.Check(p) == nil {
		t.Fatal("accepted replaced path")
	}
	if data, err := os.ReadFile(filepath.Join(root, "file")); err != nil || string(data) != "kept" {
		t.Fatal("file changed")
	}
}

func TestProjectFolderPagination(t *testing.T) {
	path, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	f := Folders{Roots: []Folder{{Path: path}}}
	const count = pageSize*2 + 3
	for i := count - 1; i >= 0; i-- {
		if err := os.Mkdir(filepath.Join(path, fmt.Sprintf("%03d", i)), 0700); err != nil {
			t.Fatal(err)
		}
	}
	read, after := 0, ""
	for {
		page, err := f.Browse(t.Context(), path, after)
		if err != nil || len(page.Folders) > pageSize {
			t.Fatal(page, err)
		}
		for _, folder := range page.Folders {
			if want := fmt.Sprintf("%03d", read); folder.Name != want {
				t.Fatal(folder.Name, want)
			}
			read++
		}
		if page.Next == "" {
			break
		}
		if page.Next <= after {
			t.Fatal("cursor did not advance")
		}
		after = page.Next
	}
	if read != count {
		t.Fatal(read)
	}
	cancelled, cancel := context.WithCancel(t.Context())
	cancel()
	if _, err := f.Create(cancelled, path, "cancelled"); err == nil {
		t.Fatal("created after cancel")
	}
}
