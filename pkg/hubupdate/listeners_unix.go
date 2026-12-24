//go:build unix

package hubupdate

import (
	"errors"
	"net"
	"os"
	"os/exec"

	"github.com/yintamaa/life-agent/pkg/localproc"
)

type listeners struct{}

func (s *supervisor) startChild(cmd *exec.Cmd, ready *os.File, w *Worker) error {
	files := []*os.File{ready}
	if w.Role == Hub {
		files = append(files, s.httpFile)
		if w.NodeEnabled {
			files = append(files, s.linkFile)
		}
	}
	return localproc.Start(cmd, files...)
}

func (w *Worker) sendListeners(*supervisor, int) error { return nil }

func inherit(fd uintptr) (net.Listener, error) {
	f := os.NewFile(fd, "inherited listener")
	if f == nil {
		return nil, errors.New("listener missing")
	}
	defer f.Close()
	return net.FileListener(f)
}

func (w *Worker) receiveListeners() error {
	var err error
	w.HTTP, err = inherit(4)
	if err == nil && w.NodeEnabled {
		w.Link, err = inherit(5)
		if err != nil {
			w.HTTP.Close()
		}
	}
	return err
}
