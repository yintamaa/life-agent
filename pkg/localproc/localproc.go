// Package localproc provides private local IPC and executable snapshots.
// The host chooses the installation path and owns the update protocol.
package localproc

import (
	"crypto/sha256"
	"fmt"
	"io"
	"os"
	"path/filepath"
)

// Shared means several processes hold the file. Report it as busy without
// designating any of them as the sole owner.
const Shared = -1

// Snapshot copies an open, checked executable into a private directory.
// Callers own the returned file until all running users have exited.
func Snapshot(dir, source, pattern string) (string, string, error) {
	in, err := os.Open(source)
	if err != nil {
		return "", "", err
	}
	defer in.Close()
	info, err := in.Stat()
	if err != nil {
		return "", "", err
	}
	if !info.Mode().IsRegular() || !trustedProgram(in, info) {
		return "", "", fmt.Errorf("更新程序必须由本人或系统所有，可执行且不可由其他用户写入，请检查 %s 的权限", source)
	}
	out, err := os.CreateTemp(dir, pattern+"*"+exeSuffix)
	if err != nil {
		return "", "", err
	}
	h := sha256.New()
	_, err = io.Copy(io.MultiWriter(h, out), in)
	if err == nil {
		err = out.Chmod(0700)
	}
	if err == nil {
		err = out.Sync()
	}
	if closeErr := out.Close(); err == nil {
		err = closeErr
	}
	if err != nil {
		_ = os.Remove(out.Name())
		return "", "", err
	}
	return out.Name(), fmt.Sprintf("%x", h.Sum(nil)), nil
}

// PrivateDir never changes permissions on an existing path.
func PrivateDir(dir string, create bool) error {
	if create {
		if err := os.MkdirAll(filepath.Dir(dir), 0700); err != nil {
			return err
		}
		if err := mkdir(dir); err != nil && !os.IsExist(err) {
			return err
		}
	}
	st, err := os.Lstat(dir)
	if err != nil {
		return err
	}
	if !st.IsDir() || !private(dir, st) {
		return fmt.Errorf("目录须为本人所有且仅本人可访问，请检查 %s 的权限", dir)
	}
	return nil
}

// Lock returns a non-blocking exclusive lock held until the file is closed.
func Lock(path string) (*os.File, error) {
	f, err := os.OpenFile(path, os.O_CREATE|os.O_RDWR, 0600)
	if err != nil {
		return nil, err
	}
	if err := lock(f); err != nil {
		f.Close()
		return nil, err
	}
	return f, nil
}
