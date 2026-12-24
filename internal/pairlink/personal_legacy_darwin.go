package pairlink

import (
	"os"
	"path/filepath"
	"syscall"
)

// The macOS-only migration helper is installed outside any project.
// Never follow symlinks or run another user's files.
func privateLegacyPath(path string, dir bool) bool {
	info, err := os.Lstat(path)
	if err != nil || info.Mode().Perm()&0077 != 0 || info.IsDir() != dir ||
		!dir && (!info.Mode().IsRegular() || info.Size() > 1<<20) {
		return false
	}
	if filepath.Base(path) == "adapter" && info.Mode().Perm() != 0700 {
		return false
	}
	st, ok := info.Sys().(*syscall.Stat_t)
	return ok && int(st.Uid) == os.Geteuid()
}
