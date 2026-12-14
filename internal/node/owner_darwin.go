package node

import "syscall"

func socketPID(fd int) int {
	// Darwin SOL_LOCAL / LOCAL_PEERPID.
	pid, err := syscall.GetsockoptInt(fd, 0, 2)
	if err != nil {
		return 0
	}
	return pid
}
