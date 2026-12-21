package work

import (
	"context"
	"encoding/json"
	"time"

	"github.com/yintamaa/life-agent/internal/node"
	"github.com/yintamaa/life-agent/pkg/dialog"
)

func (l LocalLink) SearchOutside(ctx context.Context, request node.OutsideSearch) (dialog.Page, error) {
	return l.N.SearchOutside(ctx, request)
}

func (l *remoteLink) SearchOutside(ctx context.Context, request node.OutsideSearch) (dialog.Page, error) {
	raw, err := l.callResult(ctx, "outside_search", request)
	var page dialog.Page
	if err == nil {
		err = json.Unmarshal(raw, &page)
	}
	return page, err
}

func (m *Manager) SearchOutside(ctx context.Context, name string, search dialog.Search) (dialog.Page, error) {
	m.mu.RLock()
	link, snapshot := m.nodes[name], m.outside[name]
	m.mu.RUnlock()
	reader, ok := link.(interface {
		SearchOutside(context.Context, node.OutsideSearch) (dialog.Page, error)
	})
	if !ok || link != snapshot.link || len(snapshot.list) == 0 {
		return dialog.Page{}, ErrOutsideGone
	}
	request := node.OutsideSearch{Search: search}
	for _, session := range snapshot.list {
		request.IDs = append(request.IDs, session.ID)
	}
	ctx, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()
	page, err := reader.SearchOutside(ctx, request)
	if err != nil {
		return dialog.Page{}, err
	}
	m.mu.RLock()
	defer m.mu.RUnlock()
	if m.nodes[name] != link || m.outside[name].link != link || len(page.Hits) > dialog.PageSize {
		return dialog.Page{}, ErrOutsideGone
	}
	listed := make(map[string]node.OutsideSession)
	for _, session := range m.outside[name].list {
		listed[session.ID] = session
	}
	if page.Next != nil && (len(page.Hits) == 0 || *page.Next != page.Hits[len(page.Hits)-1].Cursor) {
		return dialog.Page{}, ErrOutsideGone
	}
	for index := range page.Hits {
		hit := &page.Hits[index]
		session, ok := listed[hit.ID]
		if !ok || hit.Seq <= 0 {
			return dialog.Page{}, ErrOutsideGone
		}
		hit.Title, hit.Node, hit.Runtime, hit.Workspace = session.Title, name, session.Runtime, session.Cwd
	}
	return page, nil
}
