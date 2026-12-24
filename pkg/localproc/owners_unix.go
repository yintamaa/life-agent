//go:build unix

package localproc

import (
	"context"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
	"time"
)

// SystemTool also finds system utilities when a service has a minimal PATH.
func SystemTool(name string) string {
	if p, err := exec.LookPath(name); err == nil {
		return p
	}
	for _, dir := range []string{"/usr/sbin", "/usr/bin", "/bin", "/sbin"} {
		p := filepath.Join(dir, name)
		if st, err := os.Stat(p); err == nil && !st.IsDir() {
			return p
		}
	}
	return name
}

// FileOwners reports one PID per supplied base name or Shared.
// With a PID filter, only that specific process is eligible.
func FileOwners(ctx context.Context, files []string, pid int) (map[string]int, error) {
	out := map[string]int{}
	if len(files) == 0 {
		return out, nil
	}
	ctx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	args := []string{"-nP", "-Fpn"}
	if pid > 0 {
		args = append(args, "-a", "-p", strconv.Itoa(pid))
	}
	args = append(args, "--")
	data, err := exec.CommandContext(ctx, SystemTool("lsof"), append(args, files...)...).Output()
	var exit *exec.ExitError
	if err != nil && (!errors.As(err, &exit) || exit.ExitCode() != 1 || ctx.Err() != nil || pid > 0 || len(exit.Stderr) > 0) {
		return nil, err
	}
	var holder int
	for _, line := range strings.Split(string(data), "\n") {
		if raw, ok := strings.CutPrefix(line, "p"); ok {
			holder, err = strconv.Atoi(raw)
			if err != nil || holder <= 0 {
				return nil, errors.New("无法核对文件持有进程")
			}
		} else if strings.HasPrefix(line, "n") && holder > 0 && (pid == 0 || holder == pid) {
			name := filepath.Base(line[1:])
			if prior := out[name]; prior != 0 && prior != holder {
				out[name] = Shared
				continue
			}
			out[name] = holder
		}
	}
	return out, nil
}

// ProcessRunning probes only the supplied PID, without sending a signal.
func ProcessRunning(pid int) (bool, error) {
	if pid <= 0 {
		return false, os.ErrInvalid
	}
	proc, err := os.FindProcess(pid)
	if err != nil {
		return false, err
	}
	defer proc.Release()
	err = proc.Signal(syscall.Signal(0))
	if errors.Is(err, os.ErrProcessDone) || errors.Is(err, syscall.ESRCH) {
		return false, nil
	}
	return err == nil, err
}

// ProtectSocket ensures only the owner can use a new local socket.
func ProtectSocket(path string) error { return os.Chmod(path, 0600) }
