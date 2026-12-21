package store

import (
	"context"
	"database/sql"
	"errors"
)

// ResidentForTask also covers input posted from the ordinary task page.
func (s *Store) ResidentForTask(ctx context.Context, taskID string) (*Template, error) {
	t, err := readRecord[Template](s.db.QueryRowContext(ctx, `SELECT data FROM templates
 WHERE kind='resident' AND json_extract(data,'$.task_id')=?`, taskID))
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return &t, nil
}

// Some runtimes do not report a price. A missing amount is not a free turn.
type ResidentStats struct {
	Results    int     `json:"results"`
	Priced     int     `json:"priced"`
	CostUSD    float64 `json:"cost_usd"`
	BoundTitle string  `json:"bound_title,omitempty"`
	Closed     bool    `json:"closed,omitempty"`
}

func (s *Store) ResidentUsage(ctx context.Context, t Template) (ResidentStats, error) {
	var stats ResidentStats
	err := s.db.QueryRowContext(ctx, `SELECT COUNT(*),COUNT(COALESCE(json_extract(payload,'$.cost_usd'),NULLIF(json_extract(payload,'$.cost_reported'),0))),
 COALESCE(SUM(json_extract(payload,'$.cost_usd')),0),
 COALESCE((SELECT title FROM conversations WHERE id=?),''),
 EXISTS(SELECT 1 FROM tasks WHERE id=? AND status='done')
 FROM task_events WHERE task_id=? AND type='result'`, t.BoundConversationID, t.TaskID, t.TaskID).Scan(&stats.Results, &stats.Priced, &stats.CostUSD, &stats.BoundTitle, &stats.Closed)
	return stats, err
}

// Usage is derived from immutable receipts for the current session and never
// written back into a template, even when a timer advances.
type TemplateView struct {
	Template
	Usage *ResidentStats `json:"usage,omitempty"`
}

func (s *Store) TemplateViews(ctx context.Context) ([]TemplateView, error) {
	templates, err := s.Templates(ctx)
	if err != nil {
		return nil, err
	}
	views := make([]TemplateView, len(templates))
	for i, t := range templates {
		views[i].Template = t
		if t.Kind == Resident && t.TaskID != "" {
			stats, err := s.ResidentUsage(ctx, t)
			if err != nil {
				return nil, err
			}
			views[i].Usage = &stats
		}
	}
	return views, nil
}
