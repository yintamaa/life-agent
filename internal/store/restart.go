package store

import (
	"context"
	"database/sql"
	"errors"
)

// Only an embedded executor that has stopped can issue a restart ticket.
// It is private to the Hub, not part of the transcript or remote node protocol.
func (s *Store) SaveRestart(ctx context.Context, id string, data []byte) error {
	s.wmu.Lock()
	defer s.wmu.Unlock()
	_, err := s.db.ExecContext(ctx, "INSERT INTO task_restart(task_id,payload) VALUES (?,?)", id, data)
	return err
}

// Consume before dispatch. Never submit twice after an ambiguous process exit.
func (s *Store) TakeRestart(ctx context.Context, id string) ([]byte, error) {
	s.wmu.Lock()
	defer s.wmu.Unlock()
	var data []byte
	err := s.db.QueryRowContext(ctx, "DELETE FROM task_restart WHERE task_id=? RETURNING payload", id).Scan(&data)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	return data, err
}
