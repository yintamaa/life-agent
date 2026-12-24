package traediag

import (
	"context"
	_ "embed"
	"errors"
	"io"
	"os/exec"
	"runtime"
	"strings"
)

//go:embed trae_sessions.py
var reader string

//go:embed windows_files.py
var windowsFiles string

// Read runs the packaged offline reader for an explicit local command only.
// The caller supplies a trusted Python interpreter and a deadline.
func Read(ctx context.Context, python string, args []string, out, diag io.Writer) error {
	source := reader
	if runtime.GOOS == "windows" {
		source = windowsFiles + "\n" + reader
	}
	// stdin keeps the embedded source out of a Windows command line, whose
	// length is limited even for a direct process invocation.
	cmd := exec.CommandContext(ctx, python, append([]string{"-I", "-B", "-S", "-X", "utf8", "-"}, args...)...)
	cmd.Stdin = strings.NewReader(source)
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
