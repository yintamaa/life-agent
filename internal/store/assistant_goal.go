package store

import (
	"context"

	"github.com/yintamaa/life-agent/pkg/goal"
)

type AssistantGoal = goal.Goal

func (s *Store) ReportedTokens(ctx context.Context, id string) (int64, error) {
	var count int64
	err := s.db.QueryRowContext(ctx, `SELECT COALESCE(SUM(CASE WHEN json_valid(usage)
		THEN json_extract(usage,'$.input_tokens') + json_extract(usage,'$.output_tokens') END),0)
		FROM (SELECT json_extract(payload,'$.input') AS usage FROM task_events WHERE task_id=? AND type='result')`, id).Scan(&count)
	return count, err
}
