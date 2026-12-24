package nodeupdate

import (
	"crypto/sha256"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"sync/atomic"
	"syscall"
)

// An image remains on disk while referenced by the current/rollback slot
// or any process. Claude hooks can invoke it after later updates.
type Image struct {
	path, Digest string
	users        atomic.Int64
}

func (i *Image) retain() { i.users.Add(1) }
func (i *Image) release() {
	if i != nil && i.users.Add(-1) == 0 {
		_ = os.Remove(i.path)
	}
}

func snapshot(dir, source string) (*Image, error) {
	in, err := os.Open(source)
	if err != nil {
		return nil, err
	}
	defer in.Close()
	stat, err := in.Stat()
	if err != nil {
		return nil, err
	}
	uid := stat.Sys().(*syscall.Stat_t).Uid
	if !stat.Mode().IsRegular() || stat.Mode().Perm()&0111 == 0 || stat.Mode().Perm()&0022 != 0 || uid != 0 && uid != uint32(os.Geteuid()) {
		return nil, errors.New("更新程序必须由本人或系统所有，可执行且不可由组或其他人写入")
	}
	file, err := os.CreateTemp(dir, "executor-")
	if err != nil {
		return nil, err
	}
	img := &Image{path: file.Name()}
	defer func() {
		file.Close()
		if img.Digest == "" {
			os.Remove(img.path)
		}
	}()
	h := sha256.New()
	if _, err := io.Copy(io.MultiWriter(h, file), in); err != nil {
		return nil, err
	}
	if err := file.Chmod(0700); err != nil {
		return nil, err
	}
	if err := file.Sync(); err != nil {
		return nil, err
	}
	if err := file.Close(); err != nil {
		return nil, err
	}
	img.Digest = fmt.Sprintf("%x", h.Sum(nil))
	img.retain()
	return img, nil
}

func root(dir string, create bool) (string, error) {
	path := filepath.Join(dir, ".node-update")
	if create {
		if err := os.MkdirAll(path, 0700); err != nil {
			return "", err
		}
	}
	st, err := os.Lstat(path)
	if err != nil {
		return "", err
	}
	if !st.IsDir() || st.Mode().Perm()&0077 != 0 || st.Sys().(*syscall.Stat_t).Uid != uint32(os.Geteuid()) {
		return "", errors.New("节点更新目录须为本人所有且仅本人可访问")
	}
	return path, nil
}
