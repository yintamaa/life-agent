package traediag

import (
	"context"
	_ "embed"
	"errors"
	"io"
	"os/exec"
	"runtime"
)

//go:embed trae_sessions.py
var reader string

// Read runs the packaged offline reader for an explicit local command only.
// The caller supplies a trusted Python interpreter and a deadline.
func Read(ctx context.Context, python string, args []string, out, diag io.Writer) error {
	if runtime.GOOS == "windows" {
		return errors.New("TRAE 离线读取需要支持目录文件描述符的 macOS 或 Linux")
	}
	cmd := exec.CommandContext(ctx, python, append([]string{"-I", "-B", "-S", "-c", reader}, args...)...)
	cmd.Stdout, cmd.Stderr = out, diag
	if err := cmd.Run(); err != nil {
		if ctx.Err() != nil {
			return ctx.Err()
		}
		if errors.Is(err, exec.ErrNotFound) {
			return errors.New("请先安装 Python 3.11 或以上版本")
		}
		return err
	}
	return nil
}
