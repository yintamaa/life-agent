package work

import (
	"context"
	"encoding/json"
	"slices"

	"github.com/yintamaa/life-agent/internal/node"
	"github.com/yintamaa/life-agent/internal/store"
	"github.com/yintamaa/life-agent/pkg/agent"
	"github.com/yintamaa/life-agent/pkg/dialog"
)

func (l LocalLink) SessionImage(ctx context.Context, req node.SessionImageRequest) ([]byte, error) {
	return l.N.SessionImage(ctx, req)
}

func (l *remoteLink) SessionImage(ctx context.Context, req node.SessionImageRequest) ([]byte, error) {
	raw, err := l.callResult(ctx, "session_image", req)
	var data []byte
	if err == nil {
		err = json.Unmarshal(raw, &data)
	}
	return data, err
}

// SessionImage resolves task locations exclusively from the stored task.
// Sequence zero names the current saved task result in workflow views.
func (m *Manager) SessionImage(ctx context.Context, name, id string, seq int64, ref string) ([]byte, error) {
	req := node.SessionImageRequest{Seq: seq, Ref: ref}
	if name == "" {
		task, err := m.store.GetTask(ctx, id)
		if err != nil || task.Workdir == "" || (seq == 0 && (task.Status == store.TaskFailed || task.Status == store.TaskCanceled)) {
			return nil, dialog.ErrImage
		}
		text := task.Result
		if seq != 0 {
			events, err := m.store.TaskEvents(ctx, id, seq-1, 1)
			if err != nil || len(events) != 1 || events[0].Seq != seq ||
				(events[0].Type != agent.EvText && events[0].Type != agent.EvResult) {
				return nil, dialog.ErrImage
			}
			var payload agent.Event
			if json.Unmarshal(events[0].Payload, &payload) != nil || payload.IsError {
				return nil, dialog.ErrImage
			}
			text = payload.Text
		}
		if !dialog.ReferencesImage(StripActions(text), ref) {
			return nil, dialog.ErrImage
		}
		name = task.Node
		req.TaskID, req.Workspace, req.Workdir = task.ID, task.Workspace, task.Workdir
	} else {
		req.Outside = id
	}
	m.mu.RLock()
	link := m.nodes[name]
	valid := func() bool {
		if link == nil || m.nodes[name] != link {
			return false
		}
		snap := m.outside[name]
		return req.Outside == "" || (snap.link == link && slices.ContainsFunc(snap.list, func(s node.OutsideSession) bool { return s.ID == id }))
	}
	connected := valid()
	m.mu.RUnlock()
	reader, ok := link.(interface {
		SessionImage(context.Context, node.SessionImageRequest) ([]byte, error)
	})
	if !ok || !connected {
		return nil, dialog.ErrImage
	}
	data, err := reader.SessionImage(ctx, req)
	m.mu.RLock()
	defer m.mu.RUnlock()
	if err != nil || !valid() || dialog.ImageType(data) == "" {
		return nil, dialog.ErrImage
	}
	return data, nil
}
