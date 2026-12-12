package store

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"time"
)

// Templates belong to the hub. Running teams and workflows snapshot their
// definition so editing or deleting a template cannot redirect work in flight.
const automationSchema = `
CREATE TABLE IF NOT EXISTS templates(
 id TEXT PRIMARY KEY, kind TEXT NOT NULL, name TEXT NOT NULL,
 data TEXT NOT NULL, UNIQUE(kind,name)
);
CREATE TABLE IF NOT EXISTS workflow_runs(
 id TEXT PRIMARY KEY, state TEXT NOT NULL, updated_at INTEGER NOT NULL,
 active_task TEXT NOT NULL, data TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS workflow_runs_state ON workflow_runs(state,updated_at DESC);
CREATE INDEX IF NOT EXISTS workflow_runs_active ON workflow_runs(active_task) WHERE active_task!='';
`

const (
	Resident     = "resident"
	Roster       = "team"
	Workflow     = "workflow"
	RunRunning   = "running"
	RunWaiting   = "waiting"
	RunFailed    = "failed"
	RunDone      = "done"
	RunCancelled = "cancelled"
)

type Step struct {
	Agent       string `json:"agent"`
	Instruction string `json:"instruction"`
	Confirm     bool   `json:"confirm,omitempty"`
}

type TemplateSpec struct {
	Kind            string   `json:"kind"`
	Name            string   `json:"name"`
	Agent           string   `json:"agent,omitempty"` // resident preset or team lead
	Members         []string `json:"members,omitempty"`
	Steps           []Step   `json:"steps,omitempty"`
	IntervalMinutes int      `json:"interval_minutes,omitempty"`
	Prompt          string   `json:"prompt,omitempty"`
}

type Template struct {
	TemplateSpec
	ID string `json:"id"`
	// Resident-only state. Never taken from a client request.
	TaskID    string     `json:"task_id,omitempty"`
	Paused    bool       `json:"paused,omitempty"`
	NextAt    *time.Time `json:"next_at,omitempty"`
	LastError string     `json:"last_error,omitempty"`
}

type RunStep struct {
	Step
	TaskID   string   `json:"task_id,omitempty"`
	Previous []string `json:"previous,omitempty"`
	// Frozen output for downstream steps, even if the task is continued later.
	Output string `json:"output,omitempty"`
}

type WorkflowRun struct {
	ID             string    `json:"id"`
	TemplateID     string    `json:"template_id"`
	Name           string    `json:"name"`
	Instruction    string    `json:"instruction"`
	ConversationID string    `json:"conversation_id,omitempty"`
	Steps          []RunStep `json:"steps"`
	Current        int       `json:"current"`
	State          string    `json:"state"`
	Error          string    `json:"error,omitempty"`
	Revision       int       `json:"revision"`
	CreatedAt      time.Time `json:"created_at"`
	UpdatedAt      time.Time `json:"updated_at"`
}

func (s *Store) Template(ctx context.Context, id string) (Template, error) {
	return readRecord[Template](s.db.QueryRowContext(ctx, "SELECT data FROM templates WHERE id=?", id))
}
func (s *Store) Templates(ctx context.Context) ([]Template, error) {
	return listRecords[Template](ctx, s.db, "SELECT data FROM templates ORDER BY rowid")
}

func (s *Store) SaveTemplate(ctx context.Context, t Template) error {
	data, err := json.Marshal(t)
	if err != nil {
		return err
	}
	s.wmu.Lock()
	defer s.wmu.Unlock()
	var exists bool
	if err := s.db.QueryRowContext(ctx, "SELECT EXISTS(SELECT 1 FROM templates WHERE kind=? AND name=? AND id<>?)", t.Kind, t.Name, t.ID).Scan(&exists); err != nil {
		return err
	}
	if exists {
		return errors.New("已有同名配置")
	}
	_, err = s.db.ExecContext(ctx, `INSERT INTO templates(id,kind,name,data) VALUES(?,?,?,?)
 ON CONFLICT(id) DO UPDATE SET name=excluded.name,data=excluded.data`, t.ID, t.Kind, t.Name, string(data))
	if err == nil {
		s.changed("templates")
	}
	return err
}

func (s *Store) DeleteTemplate(ctx context.Context, id string) error {
	s.wmu.Lock()
	defer s.wmu.Unlock()
	res, err := s.db.ExecContext(ctx, "DELETE FROM templates WHERE id=?", id)
	if err != nil {
		return err
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return sql.ErrNoRows
	}
	s.changed("templates")
	return nil
}

func (s *Store) WorkflowRun(ctx context.Context, id string) (WorkflowRun, error) {
	return readRecord[WorkflowRun](s.db.QueryRowContext(ctx, "SELECT data FROM workflow_runs WHERE id=?", id))
}

func (s *Store) WorkflowRuns(ctx context.Context, runningOnly bool) ([]WorkflowRun, error) {
	if runningOnly {
		return listRecords[WorkflowRun](ctx, s.db, "SELECT data FROM workflow_runs WHERE state='running' ORDER BY updated_at")
	}
	return listRecords[WorkflowRun](ctx, s.db, `SELECT data FROM workflow_runs WHERE state IN ('waiting','running') OR id IN
 (SELECT id FROM workflow_runs WHERE state NOT IN ('waiting','running') ORDER BY updated_at DESC LIMIT 50)
 ORDER BY updated_at DESC`)
}

func (s *Store) WorkflowOwnsTask(ctx context.Context, id string) (bool, error) {
	var active bool
	err := s.db.QueryRowContext(ctx, "SELECT EXISTS(SELECT 1 FROM workflow_runs WHERE active_task=?)", id).Scan(&active)
	return active, err
}

func (s *Store) SaveRun(ctx context.Context, r *WorkflowRun) error {
	r.Revision++
	r.UpdatedAt = time.Now()
	data, err := json.Marshal(r)
	if err != nil {
		return err
	}
	active := ""
	if r.State == RunRunning {
		active = r.Steps[r.Current].TaskID
	}
	s.wmu.Lock()
	defer s.wmu.Unlock()
	_, err = s.db.ExecContext(ctx, `INSERT INTO workflow_runs(id,state,updated_at,active_task,data) VALUES(?,?,?,?,?)
 ON CONFLICT(id) DO UPDATE SET state=excluded.state,updated_at=excluded.updated_at,active_task=excluded.active_task,data=excluded.data`, r.ID, r.State, r.UpdatedAt.UnixMilli(), active, string(data))
	if err == nil {
		s.changed("workflows")
	}
	return err
}

func readRecord[T any](row interface{ Scan(...any) error }) (T, error) {
	var data string
	var record T
	if err := row.Scan(&data); err != nil {
		return record, err
	}
	err := json.Unmarshal([]byte(data), &record)
	return record, err
}

func listRecords[T any](ctx context.Context, db *sql.DB, query string) ([]T, error) {
	rows, err := db.QueryContext(ctx, query)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	result := []T{}
	for rows.Next() {
		item, err := readRecord[T](rows)
		if err != nil {
			return nil, err
		}
		result = append(result, item)
	}
	return result, rows.Err()
}

func (s *Store) WaitingWorkflows(ctx context.Context) (int, error) {
	var count int
	err := s.db.QueryRowContext(ctx, "SELECT COUNT(*) FROM workflow_runs WHERE state='waiting'").Scan(&count)
	return count, err
}
