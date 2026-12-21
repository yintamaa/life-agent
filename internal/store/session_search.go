package store

import (
	"context"

	"github.com/yintamaa/life-agent/pkg/dialog"
)

func (s *Store) SearchTaskEvents(ctx context.Context, search dialog.Search, matcher dialog.Matcher, stripActions func(string) string) (dialog.Page, error) {
	page := dialog.Page{Hits: []dialog.Match{}}
	query := `SELECT e.at,e.task_id,e.seq,e.type,t.title,t.node,t.runtime,t.workspace,t.parent_id,
 COALESCE(json_extract(NULLIF(t.team,''),'$.role'),''),
 COALESCE(json_extract(e.payload,'$.text'),'')
 FROM task_events e JOIN tasks t ON t.id=e.task_id
 WHERE e.type IN ('user','text','result','error')`
	var args []any
	if cursor := search.Before; cursor != nil {
		query += ` AND (e.at,e.task_id,e.seq)<(?,?,?)`
		args = append(args, cursor.At, cursor.ID, cursor.Seq)
	}
	query += ` AND NOT (e.type='text' AND EXISTS (
 SELECT 1 FROM task_events r WHERE r.task_id=e.task_id AND r.seq=e.seq+1 AND r.type='result'
 AND NOT COALESCE(json_extract(r.payload,'$.is_error'),0)
 AND json_extract(r.payload,'$.text')=json_extract(e.payload,'$.text')))
 ORDER BY e.at DESC,e.task_id DESC,e.seq DESC`
	rows, err := s.db.QueryContext(ctx, query, args...)
	if err != nil {
		return page, err
	}
	defer rows.Close()
	for rows.Next() {
		var hit dialog.Match
		var text string
		if err := rows.Scan(&hit.At, &hit.ID, &hit.Seq, &hit.Type, &hit.Title, &hit.Node, &hit.Runtime,
			&hit.Workspace, &hit.ParentID, &hit.Role, &text); err != nil {
			return page, err
		}
		if hit.Role == TeamMain && hit.Type == "result" {
			text = stripActions(text)
		}
		if !matcher.Find(text, &hit) {
			continue
		}
		if len(page.Hits) == dialog.PageSize {
			page.Next = &page.Hits[len(page.Hits)-1].Cursor
			break
		}
		page.Hits = append(page.Hits, hit)
	}
	return page, rows.Err()
}
