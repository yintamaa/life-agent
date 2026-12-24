package nodeupdate

import (
	"os"
	"path/filepath"
	"sync/atomic"

	"github.com/yintamaa/life-agent/pkg/localproc"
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
	path, digest, err := localproc.Snapshot(dir, source, "executor-")
	if err != nil {
		return nil, err
	}
	img := &Image{path: path, Digest: digest}
	img.retain()
	return img, nil
}

func root(dir string, create bool) (string, error) {
	path := filepath.Join(dir, ".node-update")
	if err := localproc.PrivateDir(path, create); err != nil {
		return "", err
	}
	return path, nil
}
