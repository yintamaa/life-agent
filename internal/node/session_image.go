package node

import (
	"context"
	"os"

	"github.com/yintamaa/life-agent/pkg/agent"
	"github.com/yintamaa/life-agent/pkg/dialog"
)

// SessionImageRequest is assembled by the Hub from a persisted Agent reply.
// For outside sessions the node owns the transcript and checks the reference.
type SessionImageRequest struct {
	TaskID    string `json:"task_id,omitempty"`
	Workspace string `json:"workspace,omitempty"`
	Workdir   string `json:"workdir,omitempty"`
	Outside   string `json:"outside,omitempty"`
	Seq       int64  `json:"seq,omitempty"`
	Ref       string `json:"ref"`
}

func (n *Node) SessionImage(ctx context.Context, req SessionImageRequest) ([]byte, error) {
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	if req.Outside != "" {
		if req.Seq < 1 || n.cfg.Outside.Disabled {
			return nil, dialog.ErrImage
		}
		n.outside.mu.Lock()
		file, ok := n.outside.files[req.Outside]
		n.outside.mu.Unlock()
		if !ok || file.cwd == "" {
			return nil, dialog.ErrImage
		}
		// Discovery of a transcript alone does not grant file access.
		allowed := false
		for _, ws := range n.cfg.Workspaces {
			if !ws.Worktree && ws.Path == file.cwd {
				allowed = true
				break
			}
		}
		if !allowed {
			return nil, dialog.ErrImage
		}
		events, err := n.OutsideEvents(req.Outside, req.Seq-1)
		n.outside.mu.Lock()
		current := n.outside.files[req.Outside]
		n.outside.mu.Unlock()
		if err != nil || current.path != file.path || current.cwd != file.cwd || current.runtime != file.runtime ||
			len(events) == 0 || events[0].Seq != req.Seq || events[0].Type != agent.EvText || events[0].IsError ||
			!dialog.ReferencesImage(events[0].Text, req.Ref) {
			return nil, dialog.ErrImage
		}
		req.Workdir = file.cwd
	} else if n.CheckResumeDir(req.TaskID, req.Workspace, req.Workdir) != nil {
		return nil, dialog.ErrImage
	}
	info, err := os.Lstat(req.Workdir)
	if err != nil || !info.IsDir() || ctx.Err() != nil {
		return nil, dialog.ErrImage
	}
	return dialog.ReadImage(req.Workdir, req.Ref)
}
