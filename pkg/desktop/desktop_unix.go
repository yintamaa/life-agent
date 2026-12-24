//go:build unix

package desktop

import (
	"context"
	"errors"
	"os/exec"
	"runtime"
	"strings"
	"syscall"
)

const HasPicker = runtime.GOOS == "darwin"

func openURL(ctx context.Context, page string) error {
	opener := "xdg-open"
	if runtime.GOOS == "darwin" {
		opener = "/usr/bin/open"
	}
	return exec.CommandContext(ctx, opener, page).Run()
}

func pick(ctx context.Context) (string, error) {
	out, err := exec.CommandContext(ctx, "/usr/bin/osascript", "-e", `try
		return POSIX path of (choose folder with prompt "选择要添加到当前工作台的项目文件夹")
	on error number -128
		return ""
	end try`).Output()
	return strings.TrimSuffix(string(out), "\n"), err
}

func AddressInUse(err error) bool { return errors.Is(err, syscall.EADDRINUSE) }
