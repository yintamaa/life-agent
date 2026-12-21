package agent

import (
	"os"
	"path/filepath"
	"testing"
)

func TestPublicTraeIdentity(t *testing.T) {
	for _, name := range []string{"traex", "coco", "trae-cn", "trae", "marscode"} {
		dir := t.TempDir()
		target, path := filepath.Join(dir, name), filepath.Join(dir, "traecli")
		if err := os.WriteFile(target, []byte("#!/bin/sh\necho ran > \"$0.ran\"\necho 'traecli 1.0'\n"), 0700); err != nil {
			t.Fatal(err)
		}
		if err := os.Symlink(target, path); err != nil {
			t.Fatal(err)
		}
		if err := (&Trae{Path: path}).CheckLogin(t.Context()); err == nil {
			t.Fatal("accepted", name)
		}
		if _, err := os.Stat(path + ".ran"); !os.IsNotExist(err) {
			t.Fatal("started a known conflicting executable", name)
		}
	}
	path := filepath.Join(t.TempDir(), "traecli")
	if err := os.WriteFile(path, []byte("#!/bin/sh\necho 'traex 1.0'\n"), 0700); err != nil {
		t.Fatal(err)
	}
	if _, err := (&Trae{Path: path}).Detect(t.Context()); err == nil {
		t.Fatal("accepted wrong version prefix")
	}
}
