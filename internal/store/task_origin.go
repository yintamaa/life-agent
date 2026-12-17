package store

import "context"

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
	err := s.db.QueryRowContext(ctx, `SELECT count(*) FROM tasks WHERE automatic=1 AND status NOT IN ('done','cancelled') AND team NOT LIKE '%"role":"main"%'`).Scan(&n)
	return n, err
}
