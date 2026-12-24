package node

import (
	"context"
	"path/filepath"
	"strings"
	"time"
	"unsafe"

	"golang.org/x/sys/windows"
)

// SIO_AF_UNIX_GETPEERPID from afunix.h. Unsupported peers remain read-only.
func socketPID(fd int) int {
	pid, err := peerProcessID(windows.Handle(fd))
	if err != nil {
		return 0
	}
	return int(pid)
}

func peerProcessID(fd windows.Handle) (uint32, error) {
	const peerPID = windows.IOC_OUT | windows.IOC_VENDOR | 256
	var pid, n uint32
	err := windows.WSAIoctl(fd, peerPID, nil, 0, (*byte)(unsafe.Pointer(&pid)), uint32(unsafe.Sizeof(pid)), &n, nil, 0)
	return pid, err
}

// Query only the process IDs published by the CLI's session registry.
func sessionProcesses(ctx context.Context, pids []int) map[int]procInfo {
	out := make(map[int]procInfo)
	for _, pid := range pids {
		if ctx.Err() != nil {
			break
		}
		if pid <= 0 || int(uint32(pid)) != pid {
			continue
		}
		h, err := windows.OpenProcess(windows.PROCESS_QUERY_LIMITED_INFORMATION, false, uint32(pid))
		if err != nil {
			continue
		}
		var start, exit, kernel, user windows.Filetime
		var name [32768]uint16
		n := uint32(len(name))
		if windows.GetProcessTimes(h, &start, &exit, &kernel, &user) == nil && exit == (windows.Filetime{}) && windows.QueryFullProcessImageName(h, 0, &name[0], &n) == nil {
			base := strings.ToLower(filepath.Base(windows.UTF16ToString(name[:n])))
			out[pid] = procInfo{comm: strings.TrimSuffix(base, ".exe"), start: time.Unix(0, start.Nanoseconds())}
		}
		windows.CloseHandle(h)
	}
	return out
}
