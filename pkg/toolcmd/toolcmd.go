// Package toolcmd runs a local CLI without a shell. Inputs exposes the
// launcher dependencies for project authorization before invocation.
package toolcmd

import (
	"context"
	"os/exec"
)

// CommandContext preserves argv boundaries, including prompts and paths.
// A failed launcher resolution is reported by Cmd.Start or Cmd.Run.
func CommandContext(ctx context.Context, name string, args ...string) *exec.Cmd {
	cmd := exec.CommandContext(ctx, name, args...)
	if cmd.Err != nil {
		return cmd
	}
	return resolve(ctx, cmd, args)
}
