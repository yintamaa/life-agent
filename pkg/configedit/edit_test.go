package configedit

import (
	"errors"
	"os"
	"path/filepath"
	"testing"
)

func TestReplace(t *testing.T) {
	path := filepath.Join(t.TempDir(), "settings")
	old := []byte("before")
	if err := os.WriteFile(path, old, 0600); err != nil {
		t.Fatal(err)
	}
	if err := Replace(path, Version(old), []byte("after")); err != nil {
		t.Fatal(err)
	}
	if err := Replace(path, Version(old), old); !errors.Is(err, ErrConflict) {
		t.Fatal(err)
	}
	b, err := os.ReadFile(path)
	if err != nil || string(b) != "after" {
		t.Fatal(err, string(b))
	}
}
