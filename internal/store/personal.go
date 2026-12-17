package store

import (
	"context"
	"database/sql"
	"errors"

	"github.com/yintamaa/life-agent/pkg/todo"
)

var ErrAlreadyCollected = errors.New("这条内容已在待办中，可查看待处理和已完成列表")

func (s *Store) SavePersonal(ctx context.Context, c todo.Change) error {
	s.wmu.Lock()
	defer s.wmu.Unlock()
	if c.Revision == 0 {
		res, err := s.db.ExecContext(ctx, `INSERT INTO personal_todos(id,title,due,done,conversation,source) VALUES(?,?,?,?,?,?) ON CONFLICT(id) DO NOTHING`, c.ID, c.Title, c.Due, c.Done, c.Conversation, c.Source)
		if err != nil {
			return err
		}
		n, err := res.RowsAffected()
		if err == nil && n == 0 {
			return ErrAlreadyCollected
		}
		return err
	}
	result, err := s.db.ExecContext(ctx, `UPDATE personal_todos SET title=?,due=?,done=?,revision=revision+1 WHERE id=? AND revision=?`, c.Title, c.Due, c.Done, c.ID, c.Revision)
	if err != nil {
		return err
	}
	n, err := result.RowsAffected()
	if err == nil && n == 0 {
		return sql.ErrNoRows
	}
	return err
}

func (s *Store) PersonalTodos(ctx context.Context) ([]todo.Item, error) {
	rows, err := s.db.QueryContext(ctx, `SELECT p.id,p.title,p.due,p.done,p.conversation,p.source,p.revision,coalesce(t.id,''),coalesce(t.title,''),coalesce(t.status,'')
 FROM personal_todos p LEFT JOIN personal_links l ON l.todo_id=p.id LEFT JOIN tasks t ON t.id=l.task_id
 ORDER BY p.done,p.due='',p.due,p.rowid DESC,t.created_at DESC`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	items := []todo.Item{}
	for rows.Next() {
		var v todo.Item
		var link todo.Link
		if err := rows.Scan(&v.ID, &v.Title, &v.Due, &v.Done, &v.Conversation, &v.Source, &v.Revision, &link.ID, &link.Title, &link.Status); err != nil {
			return nil, err
		}
		if len(items) == 0 || items[len(items)-1].ID != v.ID {
			v.Tasks = []todo.Link{}
			items = append(items, v)
		}
		last := &items[len(items)-1]
		if link.ID != "" {
			last.Tasks = append(last.Tasks, link)
		}
	}
	return items, rows.Err()
}
