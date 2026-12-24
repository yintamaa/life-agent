package pairlink

import (
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestLegacyPairNeedsLocalOptInAndPinnedFiles(t *testing.T) {
	t.Setenv("HOME", t.TempDir())
	root, err := os.UserConfigDir()
	must(t, err)
	dir := filepath.Join(root, "Moki", "personal-pair")
	must(t, os.MkdirAll(dir, 0700))
	if readLegacyPair() != nil {
		t.Fatal("legacy pairing on by default")
	}
	file := filepath.Join(dir, "adapter")
	content := []byte("unexecuted")
	b, err := json.Marshal(&legacyPair{Device: strings.Repeat("a", 64), Node: "0123456789", Display: "Home", SHA256: fmt.Sprintf("%x", sha256.Sum256(content))})
	must(t, err)
	must(t, os.WriteFile(filepath.Join(dir, "binding.json"), b, 0600))
	must(t, os.WriteFile(file, content, 0700))
	p := readLegacyPair()
	if p == nil || p.adapter() != file {
		t.Fatal("local binding not read")
	}
	must(t, os.WriteFile(file, []byte("changed"), 0700))
	if p.adapter() != "" {
		t.Fatal("accepted replaced executable")
	}
	must(t, os.WriteFile(file, content, 0700))
	must(t, os.Chmod(dir, 0755))
	if p.adapter() != "" || readLegacyPair() != nil {
		t.Fatal("accepted shared directory")
	}
	must(t, os.Chmod(dir, 0700))
	must(t, os.Rename(file, file+".backup"))
	must(t, os.Symlink(file+".backup", file))
	if p.adapter() != "" || readLegacyPair() != nil {
		t.Fatal("followed a symlink")
	}
}
