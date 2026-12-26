package store

import (
	"context"
	"database/sql"
	"errors"
	"strings"
	"time"

	"github.com/yintamaa/life-agent/pkg/priority"
	"github.com/yintamaa/life-agent/pkg/todo"
)

var ErrAlreadyCollected = errors.New("这条内容已在待办中，可查看待处理和已完成列表")

func (s *Store) SavePersonal(ctx context.Context, c todo.Change) error {
	s.wmu.Lock()
	defer s.wmu.Unlock()
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if c.Revision == 0 {
		if id, ok := strings.CutPrefix(c.ID, "message:"); ok {
			var original string
			err := tx.QueryRowContext(ctx, `SELECT p.id FROM priority_items p LEFT JOIN priority_context a ON a.request=p.evidence
 WHERE (p.evidence=? OR a.reply=?) AND p.conversation=?`, id, id, c.Conversation).Scan(&original)
			if err == nil {
				c.ID = "message:" + original
			} else if !errors.Is(err, sql.ErrNoRows) {
				return err
			}
		}
		res, err := tx.ExecContext(ctx, `INSERT INTO personal_todos(id,title,due,done,conversation,source) VALUES(?,?,?,?,?,?) ON CONFLICT(id) DO NOTHING`, c.ID, c.Title, c.Due, c.Done, c.Conversation, c.Source)
		if err != nil {
			return err
		}
		count, err := res.RowsAffected()
		if err != nil {
			return err
		}
		if count == 0 {
			return ErrAlreadyCollected
		}
	} else {
		result, err := tx.ExecContext(ctx, `UPDATE personal_todos SET title=?,due=?,done=?,revision=revision+1 WHERE id=? AND revision=?`, c.Title, c.Due, c.Done, c.ID, c.Revision)
		if err != nil {
			return err
		}
		count, err := result.RowsAffected()
		if err != nil {
			return err
		}
		if count == 0 {
			return sql.ErrNoRows
		}
	}
	if id, ok := strings.CutPrefix(c.ID, "message:"); ok {
		_, err = tx.ExecContext(ctx, `UPDATE priority_items SET
 title_edited=title_edited OR title<>?,day_edited=day_edited OR due_day<>?,
 title=?,due=CASE WHEN due_day=? THEN due ELSE 0 END,due_day=?,
 state=CASE WHEN ? THEN 'done' WHEN state IN ('done','ignored') THEN 'open' ELSE state END,
 revision=revision+1,updated=? WHERE id=? AND conversation=(SELECT conversation FROM personal_todos WHERE id=?)`,
			c.Title, c.Due, c.Title, c.Due, c.Due, c.Done, time.Now().UnixMilli(), id, c.ID)
		if err != nil {
			return err
		}
	}
	return tx.Commit()
}

func (s *Store) PersonalTodos(ctx context.Context) ([]todo.Item, error) {
	rows, err := s.db.QueryContext(ctx, `SELECT p.id,p.title,p.due,p.done,p.conversation,p.source,p.revision,coalesce(t.id,''),coalesce(t.title,''),coalesce(t.status,''),
 coalesce(a.id,''),coalesce(a.revision,0),coalesce(a.reason,''),coalesce(a.state,''),coalesce(a.wake,0),
 CASE WHEN a.due_day=p.due THEN a.due ELSE 0 END,coalesce(a.urgent,0),coalesce(substr(m.text,1,400),''),
 coalesce(a.automatic=0,0),coalesce(reply.text,''),CASE WHEN a.title_edited THEN '' ELSE coalesce(extra.advice,'') END,`+receiptColumns+`
 FROM personal_todos p LEFT JOIN personal_links l ON l.todo_id=p.id LEFT JOIN tasks t ON t.id=l.task_id
 LEFT JOIN priority_items a ON a.id=substr(p.id,9) AND p.id LIKE 'message:%' AND a.conversation=p.conversation
 LEFT JOIN messages m ON m.id=a.evidence
 LEFT JOIN priority_context extra ON extra.request=m.id LEFT JOIN messages reply ON reply.id=extra.reply
 LEFT JOIN priority_handoffs h ON h.item_id=coalesce(a.id,p.id) AND h.personal=(a.id IS NULL)
 LEFT JOIN tasks host ON host.id=h.task_id AND h.reply_seq=0
 ORDER BY p.done,p.due='',p.due,coalesce(a.due,0)=0,a.due,p.rowid DESC,t.created_at DESC`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	items := []todo.Item{}
	now := time.Now().UnixMilli()
	for rows.Next() {
		var v todo.Item
		var link todo.Link
		var handoff todo.Link
		var captured todo.Capture
		var hint string
		var wake int64
		if err := rows.Scan(&v.ID, &v.Title, &v.Due, &v.Done, &v.Conversation, &v.Source, &v.Revision, &link.ID, &link.Title, &link.Status,
			&captured.ID, &captured.Revision, &captured.Reason, &captured.State, &wake, &captured.Due, &captured.Urgent, &captured.Text, &captured.Manual, &captured.Acceptance, &hint,
			&handoff.ID, &handoff.Request, &handoff.Reply, &handoff.Revision, &handoff.Status); err != nil {
			return nil, err
		}
		if len(items) == 0 || items[len(items)-1].ID != v.ID {
			if captured.ID != "" {
				if captured.State == "later" && wake <= now {
					captured.State = "open"
				}
				if !captured.Manual && captured.State == "done" && captured.Reason == "对方已撤销" {
					captured.State = "ignored"
				}
				v.Capture = &captured
			}
			if !v.Done && (v.Capture == nil || captured.State == "open" && captured.Reason != "对方已撤销") {
				v.Advice = priority.Advice(v.Title, hint)
			}
			v.Tasks = []todo.Link{}
			if handoff.ID != "" {
				v.Tasks = append(v.Tasks, handoff)
			}
			items = append(items, v)
		}
		last := &items[len(items)-1]
		if link.ID != "" {
			last.Tasks = append(last.Tasks, link)
		}
	}
	return items, rows.Err()
}
