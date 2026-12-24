//go:build unix

package localproc

import (
	"errors"
	"os"
	"os/exec"
	"syscall"
)

const exeSuffix = ""

func trustedProgram(_ *os.File, st os.FileInfo) bool {
	uid := st.Sys().(*syscall.Stat_t).Uid
	return st.Mode().Perm()&0111 != 0 && st.Mode().Perm()&0022 == 0 && (uid == 0 || uid == uint32(os.Geteuid()))
}

func mkdir(dir string) error { return os.Mkdir(dir, 0700) }

func private(_ string, st os.FileInfo) bool {
	return st.Mode().Perm()&0077 == 0 && st.Sys().(*syscall.Stat_t).Uid == uint32(os.Geteuid())
}

func PrivateSocket(path string) bool {
	st, err := os.Stat(path)
	return err == nil && st.Mode()&os.ModeSocket != 0 && st.Mode().Perm()&0022 == 0 && st.Sys().(*syscall.Stat_t).Uid == uint32(os.Geteuid())
}

// SocketDir uses short private paths even when TMPDIR is long on macOS.
func SocketDir(prefix string) (string, error) { return os.MkdirTemp("/tmp", prefix) }

func lock(f *os.File) error {
	return syscall.Flock(int(f.Fd()), syscall.LOCK_EX|syscall.LOCK_NB)
}

// Start passes only the supplied extra files to an isolated child process.
func Start(cmd *exec.Cmd, files ...*os.File) error {
	cmd.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
	cmd.ExtraFiles = files
	return cmd.Start()
}

func InheritedPipe(index int) (*os.File, error) {
	fd := 3 + index
	syscall.CloseOnExec(fd)
	file := os.NewFile(uintptr(fd), "worker pipe")
	if file == nil {
		return nil, errors.New("缺少工作进程管道")
	}
	return file, nil
}
