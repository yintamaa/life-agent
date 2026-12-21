package store

import (
	"context"
	"encoding/json"
	"time"
)

const automaticSessionSQL = `(t.automatic=1 OR t.parent_id<>'' OR
 COALESCE(json_extract(NULLIF(t.team,''),'$.role'),'') IN ('sub','note'))`

type SessionChild struct {
	ID               string    `json:"id"`
	Title            string    `json:"title"`
	Status           string    `json:"status"`
	Node             string    `json:"node"`
	Workspace        string    `json:"workspace"`
	Runtime          string    `json:"runtime"`
	SessionID        string    `json:"session_id"`
	UpdatedAt        time.Time `json:"updated_at"`
	PendingApprovals int       `json:"pending_approvals"`
}

type SessionTask struct {
	Task
	Children []SessionChild `json:"children,omitempty"`
}

func (s *Store) SessionTasks(ctx context.Context, tasks []Task) ([]SessionTask, error) {
	result := make([]SessionTask, len(tasks))
	parents := make(map[string]int)
	var ids []string
	for index, task := range tasks {
		result[index].Task = task
		if task.Team == nil || task.Team.Role != TeamMain {
			parents[task.ID] = index
			ids = append(ids, task.ID)
		}
	}
	if len(ids) == 0 {
		return result, nil
	}
	encoded, err := json.Marshal(ids)
	if err != nil {
		return nil, err
	}
	rows, err := s.db.QueryContext(ctx, `SELECT t.parent_id,t.id,t.title,t.status,t.node,t.workspace,t.runtime,
 t.session_id,t.updated_at,(SELECT COUNT(*) FROM approvals a WHERE a.task_id=t.id AND a.status='pending' AND a.expires_at>?)
 FROM tasks t WHERE t.parent_id!='' AND t.parent_id IN (SELECT value FROM json_each(?)) ORDER BY t.updated_at DESC,t.id`, time.Now().UnixMilli(), string(encoded))
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var child SessionChild
		var parent string
		var updated int64
		if err := rows.Scan(&parent, &child.ID, &child.Title, &child.Status, &child.Node, &child.Workspace, &child.Runtime,
			&child.SessionID, &updated, &child.PendingApprovals); err != nil {
			return nil, err
		}
		child.UpdatedAt = fromMS(updated)
		index := parents[parent]
		result[index].Children = append(result[index].Children, child)
	}
	return result, rows.Err()
}

// Only promote historical rows with a recorded trigger. A title, auto_start
// or a team role alone says nothing about who submitted a task.
func (s *Store) migrateTaskOrigin() error {
	tx, err := s.db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	var present bool
	if err := tx.QueryRow("SELECT EXISTS(SELECT 1 FROM pragma_table_info('tasks') WHERE name='automatic')").Scan(&present); err != nil {
		return err
	}
	if present {
		return nil
	}
	_, err = tx.Exec(`
 ALTER TABLE tasks ADD COLUMN automatic INTEGER NOT NULL DEFAULT 0;
 WITH RECURSIVE triggered(id) AS (
   SELECT body FROM client_ops WHERE key GLOB 'task|ux-*-*' AND status=201
   UNION
   SELECT j.value FROM workflow_runs w, json_tree(w.data,'$.steps') j
   WHERE j.key='task_id' AND (json_extract(w.data,'$.trigger') IS NOT NULL OR json_extract(w.data,'$.scheduled_at') IS NOT NULL)
   UNION
   SELECT t.id FROM tasks t JOIN triggered p ON t.parent_id=p.id WHERE p.id!=''
 )
 UPDATE tasks SET automatic=1 WHERE id IN (SELECT id FROM triggered);
 `)
	if err != nil {
		return err
	}
	return tx.Commit()
}

// Keep existing aggregate counts available to older clients.
func (s *Store) AutomaticCount(ctx context.Context) (int, error) {
	var n int
	err := s.db.QueryRowContext(ctx, `SELECT count(*) FROM tasks t WHERE `+automaticSessionSQL+` AND status NOT IN ('done','cancelled') AND team NOT LIKE '%"role":"main"%'`).Scan(&n)
	return n, err
}
