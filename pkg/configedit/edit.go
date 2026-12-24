// Package configedit applies versioned edits to a single trusted local file.
package configedit

import (
	"crypto/sha256"
	"errors"
	"fmt"
	"os"
	"path/filepath"
)

var ErrConflict = errors.New("配置已被修改，请重新读取后再编辑")
var ErrInvalid = errors.New("配置值无效")

func Version(data []byte) string { return fmt.Sprintf("%x", sha256.Sum256(data)) }

// Replace checks the expected revision immediately before the atomic rename.
// The owner serializes updates. Never follow a replacement symlink.
func Replace(path, expected string, data []byte) error {
	f, err := os.CreateTemp(filepath.Dir(path), ".settings-*")
	if err != nil {
		return err
	}
	defer os.Remove(f.Name())
	if _, err = f.Write(data); err == nil {
		err = f.Sync()
	}
	closeErr := f.Close()
	if err != nil {
		return err
	}
	if closeErr != nil {
		return closeErr
	}
	info, err := os.Lstat(path)
	if err != nil {
		return err
	}
	if !info.Mode().IsRegular() {
		return ErrConflict
	}
	previous, err := os.ReadFile(path)
	if err != nil {
		return err
	}
	if Version(previous) != expected {
		return ErrConflict
	}
	return os.Rename(f.Name(), path)
}

// Field describes one editable value. Lists are presented as newline-separated text.
type Field struct {
	Key     string   `json:"key"`
	Label   string   `json:"label"`
	Hint    string   `json:"hint"`
	Group   string   `json:"group"`
	Kind    string   `json:"kind"`
	Value   string   `json:"value"`
	Options []string `json:"options,omitempty"`
	Live    bool     `json:"live,omitempty"`
	Pending bool     `json:"pending,omitempty"`
}
type Snapshot struct {
	Version string  `json:"version"`
	Fields  []Field `json:"fields"`
}
type Change struct {
	Version string            `json:"version"`
	Values  map[string]string `json:"values"`
}
