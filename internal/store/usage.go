package store

import (
	"context"
	"time"

	"github.com/yintamaa/life-agent/pkg/agent"
)

func (s *Store) AgentUsage(ctx context.Context, now time.Time) (*agent.UsageReport, error) {
	report := agent.NewUsageReport(now)
	rows, err := s.db.QueryContext(ctx, `SELECT e.at, t.node, t.workspace,
 CASE WHEN json_extract(NULLIF(t.team,''),'$.role')='main' THEN '' ELSE t.runtime END, e.payload
 FROM task_events e JOIN tasks t ON t.id=e.task_id
 WHERE e.type IN ('result','usage') AND e.at BETWEEN ? AND ? ORDER BY e.at`,
		report.Since().UnixMilli(), now.UnixMilli())
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var at int64
		var node, workspace, runtime string
		var payload []byte
		if err := rows.Scan(&at, &node, &workspace, &runtime, &payload); err != nil {
			return nil, err
		}
		report.Add(time.UnixMilli(at), node, workspace, agent.ReadUsage(payload, runtime))
	}
	return report, rows.Err()
}

func (s *Store) ReportedTokens(ctx context.Context, id string) (int64, error) {
	rows, err := s.db.QueryContext(ctx, `SELECT t.runtime, e.payload FROM task_events e
 JOIN tasks t ON t.id=e.task_id WHERE e.task_id=? AND e.type IN ('result','usage')`, id)
	if err != nil {
		return 0, err
	}
	defer rows.Close()
	var total int64
	for rows.Next() {
		var runtime string
		var payload []byte
		if err := rows.Scan(&runtime, &payload); err != nil {
			return 0, err
		}
		if usage := agent.ReadUsage(payload, runtime).Tokens; usage != nil {
			total += usage.Total()
		}
	}
	return total, rows.Err()
}
