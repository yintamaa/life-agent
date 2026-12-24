//go:build unix

package toolcmd

import (
	"context"
	"os"
	"os/exec"
)

func resolve(_ context.Context, cmd *exec.Cmd, _ []string) *exec.Cmd { return cmd }

func Native(info os.FileInfo) bool {
	return info != nil && info.Mode().IsRegular() && info.Mode().Perm()&0111 != 0
}

// Unix scripts carry their own interpreter directive.
func Inputs(path string) ([]string, error) {
	info, err := os.Stat(path)
	if err != nil {
		return nil, err
	}
	if !Native(info) {
		return nil, os.ErrPermission
	}
	return nil, nil
}
