package hubupdate

import (
	"errors"
	"fmt"
	"net"
	"os"
	"os/exec"
	"unsafe"

	"github.com/yintamaa/life-agent/pkg/localproc"
	"golang.org/x/sys/windows"
)

// Winsock duplicates sockets for a specific process only after Start.
// Pass the one-use records on the private startup pipe, never in argv.
type listeners struct {
	HTTPInfo, LinkInfo *windows.WSAProtocolInfo
}

func (s *supervisor) startChild(cmd *exec.Cmd, ready *os.File, w *Worker) error {
	return localproc.Start(cmd, ready)
}

func (w *Worker) sendListeners(s *supervisor, pid int) error {
	if w.Role != Hub {
		return nil
	}
	w.HTTPInfo = new(windows.WSAProtocolInfo)
	if err := windows.WSADuplicateSocket(windows.Handle(s.httpFile.Fd()), uint32(pid), w.HTTPInfo); err != nil {
		return err
	}
	if w.NodeEnabled {
		w.LinkInfo = new(windows.WSAProtocolInfo)
		return windows.WSADuplicateSocket(windows.Handle(s.linkFile.Fd()), uint32(pid), w.LinkInfo)
	}
	return nil
}

func inherit(info *windows.WSAProtocolInfo) (net.Listener, error) {
	if info == nil {
		return nil, errors.New("listener missing")
	}
	h, err := windows.WSASocket(-1, -1, -1, info, 0, windows.WSA_FLAG_OVERLAPPED|windows.WSA_FLAG_NO_HANDLE_INHERIT)
	if err != nil {
		return nil, err
	}
	// A previous Hub (even one that crashed) may still have its IOCP
	// associated with the shared socket. Only the new Hub can be running
	// here. Detach the old port before Go registers this process's poller,
	// just as net.TCPListener.File does for the initial handoff. An
	// unattached socket returns STATUS_INVALID_PARAMETER. FileListener
	// below still has to register a usable completion port.
	var completion struct {
		Port windows.Handle
		Key  uintptr
	}
	if err := windows.NtSetInformationFile(h, &windows.IO_STATUS_BLOCK{}, (*byte)(unsafe.Pointer(&completion)), uint32(unsafe.Sizeof(completion)), windows.FileReplaceCompletionInformation); err != nil && !errors.Is(err, windows.STATUS_INVALID_PARAMETER) {
		windows.Closesocket(h)
		return nil, fmt.Errorf("reset socket completion port: %w", err)
	}
	f := os.NewFile(uintptr(h), "inherited socket")
	defer f.Close()
	return net.FileListener(f)
}

func (w *Worker) receiveListeners() error {
	var err error
	w.HTTP, err = inherit(w.HTTPInfo)
	if err == nil && w.NodeEnabled {
		w.Link, err = inherit(w.LinkInfo)
		if err != nil {
			w.HTTP.Close()
		}
	}
	return err
}
