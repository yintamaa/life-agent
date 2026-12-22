package store

import "context"

// A task can have at most one pending input. Never put it into the transcript
// before dispatch. The payload also carries the inherited effort and any error.
func (s *Store) SavePendingInput(ctx context.Context, id string, payload []byte) error {
	s.wmu.Lock()
	defer s.wmu.Unlock()
	if payload == nil {
		_, err := s.db.ExecContext(ctx, "DELETE FROM task_pending_input WHERE task_id=?", id)
		return err
	}
	_, err := s.db.ExecContext(ctx, `INSERT INTO task_pending_input(task_id,payload) VALUES (?,?)
 ON CONFLICT(task_id) DO UPDATE SET payload=excluded.payload`, id, payload)
	return err
}

func (s *Store) PendingInputs(ctx context.Context) (map[string][]byte, error) {
	rows, err := s.db.QueryContext(ctx, "SELECT task_id,payload FROM task_pending_input")
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	result := make(map[string][]byte)
	for rows.Next() {
		var id string
		var data []byte
		if err := rows.Scan(&id, &data); err != nil {
			return nil, err
		}
		result[id] = data
	}
	return result, rows.Err()
}
