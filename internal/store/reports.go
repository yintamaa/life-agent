package store

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"strings"
	"time"

	kb "github.com/yintamaa/life-agent/internal/knowledge"
)

type LibraryReport struct {
	ID     string `json:"id"`
	Task   string `json:"task"`
	State  string `json:"state"`
	Result string `json:"result,omitempty"`
}
type Batch struct{ ID, Project, Topic, Input string }

// Partition by project and topic before batching. Include titles and actual
// content in the key, never timestamps or a sliding window of recent notes.
func (c Collection) Batches() []Batch {
	var out []Batch
	var buf strings.Builder
	flush := func() {
		if buf.Len() == 0 {
			return
		}
		input := buf.String()
		out = append(out, Batch{kb.Hash(c.Project + "\x00" + c.Topic + "\x00" + input), c.Project, c.Topic, input})
		buf.Reset()
	}
	for _, a := range c.Items {
		line, _ := json.Marshal([]string{a.State, a.Title, a.Body})
		if buf.Len()+len(line) > 18000 {
			flush()
		}
		buf.Write(line)
		buf.WriteByte('\n')
	}
	flush()
	return out
}

func (s *Store) LibraryReports(ctx context.Context) (map[string]LibraryReport, error) {
	rows, err := s.db.QueryContext(ctx, "SELECT id,task,state,result FROM library_reports WHERE state!='superseded'")
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := map[string]LibraryReport{}
	for rows.Next() {
		var r LibraryReport
		if err = rows.Scan(&r.ID, &r.Task, &r.State, &r.Result); err != nil {
			return nil, err
		}
		out[r.ID] = r
	}
	return out, rows.Err()
}

func (s *Store) RunningReport(ctx context.Context) (string, error) {
	var task string
	err := s.db.QueryRowContext(ctx, "SELECT task FROM library_reports WHERE state='running' LIMIT 1").Scan(&task)
	if errors.Is(err, sql.ErrNoRows) {
		return "", nil
	}
	return task, err
}

func (s *Store) ReserveReport(ctx context.Context, b Batch, id string) (bool, error) {
	now := time.Now()
	res, err := s.db.ExecContext(ctx, `INSERT OR IGNORE INTO library_reports(id,project,topic,task,state,created)
 SELECT ?,?,?,?,'running',? WHERE EXISTS(SELECT 1 FROM cursors WHERE source='library' AND key='ai' AND value='yes')
 AND NOT EXISTS(SELECT 1 FROM library_reports WHERE state='running')
 AND (SELECT count(*) FROM library_reports WHERE created>?)<12`, b.ID, b.Project, b.Topic, id, now.UnixMilli(), now.Add(-24*time.Hour).UnixMilli())
	if err != nil {
		return false, err
	}
	n, err := res.RowsAffected()
	return n > 0, err
}

func (s *Store) FinishReport(ctx context.Context, task, result string, success bool) error {
	result = strings.TrimSpace(result)
	state := "done"
	if !success || result == "" {
		state = "failed"
		result = ""
	}
	_, err := s.db.ExecContext(ctx, "UPDATE library_reports SET state=?,result=substr(?,1,5000) WHERE task=? AND state='running'", state, result, task)
	return err
}

func (s *Store) RetryReport(ctx context.Context, id string) error {
	// Retain the read-only marker for every older attempt.
	_, err := s.db.ExecContext(ctx, "UPDATE library_reports SET state='superseded',id=task WHERE id=? AND state='failed'", id)
	return err
}
