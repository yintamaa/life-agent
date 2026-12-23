package work

import (
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"net/http"
	"time"

	"github.com/yintamaa/life-agent/internal/node"
	"github.com/yintamaa/life-agent/internal/store"
	"github.com/yintamaa/life-agent/pkg/workspace"
)

// Only the in-process test adapter and the supervisor's dedicated connection
// have these capabilities. A remote node cannot become local in its hello.
type localAccess interface {
	AddWorkspace(context.Context, workspace.Project) (node.Info, error)
	InputTicket(string) string
	Steer(context.Context, string, string, string) error
	ChangeTool(context.Context, string, string, string, string) (node.Info, error)
	ProjectModels(context.Context, string, string) (node.ModelCatalog, error)
	SupportsCodexEffort(string, string) bool
	CheckResumeDir(string, string, string) error
	Models(context.Context, string) node.ModelCatalog
}

func localNode(l NodeLink) (localAccess, bool) {
	switch n := l.(type) {
	case LocalLink:
		return n.N, true
	case *remoteLink:
		if n.local {
			return n, true
		}
	}
	return nil, false
}

func (l *remoteLink) localCall(ctx context.Context, method string, params node.LocalRequest, result any) error {
	if !l.local {
		return errors.New("仅本机节点可用")
	}
	raw, err := l.callResult(ctx, method, params)
	if err != nil || result == nil {
		return err
	}
	return json.Unmarshal(raw, result)
}

func (l *remoteLink) InputTicket(id string) string {
	ctx, cancel := context.WithTimeout(context.Background(), time.Second)
	defer cancel()
	var ticket string
	_ = l.localCall(ctx, "local_ticket", node.LocalRequest{TaskID: id}, &ticket)
	return ticket
}

func (l *remoteLink) Steer(ctx context.Context, id, ticket, text string) error {
	return l.localCall(ctx, "local_steer", node.LocalRequest{TaskID: id, Ticket: ticket, Text: text}, nil)
}

func (l *remoteLink) ChangeTool(ctx context.Context, workspace, runtime, action, key string) (node.Info, error) {
	return l.changeInfo(ctx, "local_tool", node.LocalRequest{Workspace: workspace, Runtime: runtime, Action: action, Key: key})
}

func (l *remoteLink) AddWorkspace(ctx context.Context, p workspace.Project) (node.Info, error) {
	return l.changeInfo(ctx, "local_workspace", node.LocalRequest{Project: &p})
}

func (l *remoteLink) changeInfo(ctx context.Context, method string, params node.LocalRequest) (node.Info, error) {
	l.changeMu.Lock()
	defer l.changeMu.Unlock()
	var info node.Info
	err := l.localCall(ctx, method, params, &info)
	if err == nil {
		l.mu.Lock()
		l.info = info
		l.mu.Unlock()
	}
	return info, err
}

func (l *remoteLink) ProjectModels(ctx context.Context, runtime, workspace string) (node.ModelCatalog, error) {
	var out node.ModelCatalog
	err := l.localCall(ctx, "local_models", node.LocalRequest{Runtime: runtime, Workspace: workspace}, &out)
	return out, err
}

func (l *remoteLink) SupportsCodexEffort(model, effort string) bool {
	var supported bool
	return l.localCall(context.Background(), "local_effort", node.LocalRequest{Model: model, Effort: effort}, &supported) == nil && supported
}

func (l *remoteLink) CheckResumeDir(task, workspace, dir string) error {
	return l.localCall(context.Background(), "local_resume_dir", node.LocalRequest{TaskID: task, Workspace: workspace, Dir: dir}, nil)
}

func (l *remoteLink) Models(ctx context.Context, runtime string) node.ModelCatalog {
	var out node.ModelCatalog
	_ = l.localCall(ctx, "local_catalog", node.LocalRequest{Runtime: runtime}, &out)
	return out
}

func (m *Manager) LocalModels(ctx context.Context, runtime string) node.ModelCatalog {
	link, _ := m.link(m.localName)
	if n, ok := localNode(link); ok {
		return n.Models(ctx, runtime)
	}
	return node.ModelCatalog{}
}

// ReserveLocal is called before starting any network listeners. The returned
// channel closes after the private link's initial replay and reconciliation.
func (m *Manager) ReserveLocal(name string) <-chan struct{} {
	m.localName = name
	m.localReady = make(chan struct{})
	return m.localReady
}

// ServeLocalNode must only be mounted on the private inherited listener.
func (m *Manager) ServeLocalNode(w http.ResponseWriter, r *http.Request) {
	if m.localName == "" {
		http.Error(w, "local node disabled", http.StatusForbidden)
		return
	}
	m.serveNode(m.localName, true, w, r)
}

// This runs off the WebSocket reader. Resuming a stopped native thread
// requires RPC responses on the same socket. Never resume a live turn.
func (m *Manager) localSynced(l *remoteLink, interrupted []store.Task) {
	m.bg.Go(func() {
		for _, t := range interrupted {
			if current, _ := m.link(l.name); current != l {
				return
			}
			resumed, err := m.recoverInterrupted(context.Background(), t)
			if err != nil {
				slog.Error("recover stopped turn", "task", t.ID, "err", err)
				l.conn.Close()
				return
			}
			if !resumed {
				if err := m.missingTurn(context.Background(), t.ID); err != nil {
					l.conn.Close()
					return
				}
			}
		}
		if current, _ := m.link(l.name); current != l {
			return
		}
		m.resumePendingInputs(l.name)
		m.resumeTeams()
		m.localOnce.Do(func() { close(m.localReady) })
	})
}
