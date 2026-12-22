package node

import (
	"context"
	"errors"
	"os"
	"path/filepath"
)

// Only the embedded node receives this cause. A user cancellation that won
// the race must never become a request to restart.
type restartStop struct {
	save func(TurnReq, string) error
}

func (*restartStop) Error() string { return "Hub 更新暂停" }

// StopForRestart waits for the CLI to exit before letting the Hub persist a
// continuation. A timed-out or still executing CLI has no restart ticket.
func (n *Node) StopForRestart(ctx context.Context, save func(TurnReq, string) error) error {
	n.mu.Lock()
	n.paused = true
	var waits []<-chan struct{}
	for _, s := range n.sessions {
		if s.interrupt != nil {
			s.interrupt(&restartStop{save})
			waits = append(waits, s.finished)
		}
	}
	n.mu.Unlock()
	for _, done := range waits {
		select {
		case <-done:
		case <-ctx.Done():
			return ctx.Err()
		}
	}
	return nil
}

// Check the saved directory before prepareWorkdir can create a replacement.
func (n *Node) CheckResumeDir(task, workspace, dir string) error {
	ws, ok := n.workspace(workspace)
	if !ok || !taskIDRe.MatchString(task) {
		return errors.New("原工作区不可用")
	}
	want := ws.Path
	if ws.Worktree {
		want = filepath.Join(n.cfg.DataDir, "worktrees", safeName(ws.Name), task)
	}
	path, err := filepath.Abs(want)
	info, statErr := os.Stat(path)
	if err != nil || statErr != nil || !info.IsDir() || path != dir {
		return errors.New("原会话目录已变化，请检查工作区")
	}
	return nil
}
