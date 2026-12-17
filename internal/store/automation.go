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
CREATE TABLE IF NOT EXISTS message_rules(
 id TEXT PRIMARY KEY, conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
 template_id TEXT NOT NULL REFERENCES templates(id) ON DELETE CASCADE, data TEXT NOT NULL,
 armed_at INTEGER NOT NULL,
 UNIQUE(conversation_id,template_id)
);
CREATE TABLE IF NOT EXISTS workflow_runs(
 id TEXT PRIMARY KEY, state TEXT NOT NULL, updated_at INTEGER NOT NULL,
 active_task TEXT NOT NULL, data TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS owner_stops(run_id TEXT PRIMARY KEY REFERENCES workflow_runs(id) ON DELETE CASCADE);
CREATE INDEX IF NOT EXISTS workflow_runs_state ON workflow_runs(state,updated_at DESC);
CREATE INDEX IF NOT EXISTS workflow_runs_recent ON workflow_runs(updated_at)
 WHERE state NOT IN ('waiting','running','draft','sending','uncertain');
CREATE INDEX IF NOT EXISTS workflow_runs_template ON workflow_runs(json_extract(data,'$.template_id'),updated_at DESC);
CREATE INDEX IF NOT EXISTS workflow_runs_conversation ON workflow_runs(json_extract(data,'$.conversation_id'),updated_at DESC);
CREATE INDEX IF NOT EXISTS workflow_rule_waiting ON workflow_runs(json_extract(data,'$.trigger.rule_id')) WHERE state='waiting';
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
	RunDraft     = "draft"
	RunSending   = "sending"
	RunSent      = "sent"
	RunUncertain = "uncertain"
)

// Conditions read a previously frozen result. From is one-based, matching
// the step numbers in the editor. No arbitrary expressions are evaluated.
type Condition struct {
	From  int    `json:"from"`
	Op    string `json:"op"`
	Value string `json:"value"`
}

type Branch struct {
	Agent       string `json:"agent"`
	Instruction string `json:"instruction"`
}

type BranchResult struct {
	TaskID    string   `json:"task_id,omitempty"`
	Previous  []string `json:"previous,omitempty"`
	Done      bool     `json:"done,omitempty"`
	Output    string   `json:"output,omitempty"`
	Error     string   `json:"error,omitempty"`
	Truncated bool     `json:"truncated,omitempty"`
}

type Step struct {
	When        *Condition `json:"when,omitempty"`
	Parallel    []Branch   `json:"parallel,omitempty"`
	TeamID      string     `json:"team_id,omitempty"`
	Agent       string     `json:"agent"`
	Instruction string     `json:"instruction"`
	Confirm     bool       `json:"confirm,omitempty"`
}

type TemplateSpec struct {
	AssistantRole      string   `json:"assistant_role,omitempty"`
	Notes              string   `json:"notes,omitempty"`
	SingleConversation bool     `json:"single_conversation,omitempty"`
	CostLimitUSD       float64  `json:"cost_limit_usd,omitempty"`
	DraftReply         bool     `json:"draft_reply,omitempty"`
	Kind               string   `json:"kind"`
	Name               string   `json:"name"`
	Agent              string   `json:"agent,omitempty"` // resident preset or team lead
	Members            []string `json:"members,omitempty"`
	Steps              []Step   `json:"steps,omitempty"`
	IntervalMinutes    int      `json:"interval_minutes,omitempty"`
	Prompt             string   `json:"prompt,omitempty"`
}

type Template struct {
	TemplateSpec
	ID string `json:"id"`
	// Server-managed state. Never taken from a client request.
	BoundConversationID string     `json:"bound_conversation_id,omitempty"`
	LastScheduledID     string     `json:"last_scheduled_id,omitempty"`
	SkippedTicks        int        `json:"skipped_ticks,omitempty"`
	TaskID              string     `json:"task_id,omitempty"`
	Paused              bool       `json:"paused,omitempty"`
	NextAt              *time.Time `json:"next_at,omitempty"`
	LastError           string     `json:"last_error,omitempty"`
}

type RunStep struct {
	Skipped   string         `json:"skipped,omitempty"`
	Truncated bool           `json:"truncated,omitempty"`
	Branches  []BranchResult `json:"branches,omitempty"`
	Roster    *Template      `json:"roster,omitempty"`
	Step
	TaskID   string   `json:"task_id,omitempty"`
	Previous []string `json:"previous,omitempty"`
	// Frozen output for downstream steps, even if the task is continued later.
	Output string `json:"output,omitempty"`
}

type WorkflowRun struct {
	Delivery    *Delivery  `json:"delivery,omitempty"`
	ScheduledAt *time.Time `json:"scheduled_at,omitempty"`
	// Derived for history views, including leads outside the recent task list.
	TeamPhase      string          `json:"team_phase,omitempty"`
	Trigger        *MessageTrigger `json:"trigger,omitempty"`
	DraftReply     bool            `json:"draft_reply,omitempty"`
	Reply          string          `json:"reply,omitempty"`
	ID             string          `json:"id"`
	TemplateID     string          `json:"template_id"`
	Name           string          `json:"name"`
	Instruction    string          `json:"instruction"`
	ConversationID string          `json:"conversation_id,omitempty"`
	Steps          []RunStep       `json:"steps"`
	Current        int             `json:"current"`
	State          string          `json:"state"`
	Error          string          `json:"error,omitempty"`
	Revision       int             `json:"revision"`
	CreatedAt      time.Time       `json:"created_at"`
	UpdatedAt      time.Time       `json:"updated_at"`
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
	return s.WorkflowHistory(ctx, "")
}

// Apply the source filter before limiting history. A busy channel should
// not hide the last completed runs of a quieter one.
func (s *Store) WorkflowHistory(ctx context.Context, conversation string) ([]WorkflowRun, error) {
	return s.FilterWorkflowHistory(ctx, WorkflowFilter{Conversation: conversation})
}

// Include keeps a deep-linked record visible beyond the most recent 50,
// without allowing the link to escape the current conversation or template.
type WorkflowFilter struct{ Conversation, Template, Include string }

func (s *Store) FilterWorkflowHistory(ctx context.Context, filter WorkflowFilter) ([]WorkflowRun, error) {
	conversation := filter.Conversation
	var where string
	var args []any
	if conversation != "" {
		where = " WHERE json_extract(data,'$.conversation_id')=?"
		args = append(args, conversation)
	}
	if filter.Template != "" {
		if where != "" {
			where += " AND "
		} else {
			where = " WHERE "
		}
		where += "json_extract(data,'$.template_id')=?"
		args = append(args, filter.Template)
	}
	args = append(args, filter.Include)
	// Keep the three scans separate so SQLite can use the state, recent
	// history and ID indexes instead of materializing all past runs.
	return listRecords[WorkflowRun](ctx, s.db, `WITH scoped AS NOT MATERIALIZED (
 SELECT rowid AS position,id,state,updated_at FROM workflow_runs`+where+`
 ), recent AS (
 SELECT id FROM scoped WHERE state NOT IN ('waiting','running','draft','sending','uncertain') ORDER BY updated_at DESC,position DESC LIMIT 50
 )
 SELECT CASE WHEN t.team<>'' THEN json_set(w.data,'$.team_phase',json_extract(t.team,'$.phase')) ELSE w.data END
 FROM workflow_runs w LEFT JOIN tasks t ON t.id=w.active_task WHERE w.id IN (
 SELECT id FROM scoped WHERE state IN ('waiting','running','draft','sending','uncertain')
 UNION ALL SELECT id FROM scoped WHERE id=?
 UNION ALL SELECT id FROM recent
 ) ORDER BY w.updated_at DESC,w.rowid DESC`, args...)
}

func (s *Store) WorkflowOwnsTask(ctx context.Context, id string) (bool, error) {
	var active bool
	if id == "" {
		return false, nil
	}
	// Repeat the partial index predicate: the planner cannot infer a
	// nonempty active_task from the bound parameter alone.
	err := s.db.QueryRowContext(ctx, `SELECT EXISTS(
 SELECT 1 FROM workflow_runs WHERE active_task!='' AND active_task=?
 UNION ALL
 SELECT 1 FROM workflow_runs w, json_each(w.data,'$.steps[' || json_extract(w.data,'$.current') || '].branches') b
 WHERE w.state='running' AND w.active_task='' AND json_extract(b.value,'$.task_id')=?
 )`, id, id).Scan(&active)
	return active, err
}

func (s *Store) SaveRun(ctx context.Context, r *WorkflowRun) error {
	s.wmu.Lock()
	defer s.wmu.Unlock()
	// An already committed /stop wins even before the next scheduler tick.
	if r.Trigger != nil && r.Trigger.Owner && (r.State == RunRunning || r.State == RunSending) {
		var stopped bool
		if err := s.db.QueryRowContext(ctx, "SELECT EXISTS(SELECT 1 FROM owner_stops WHERE run_id=?)", r.ID).Scan(&stopped); err != nil {
			return err
		}
		if stopped {
			return errors.New("该指令已请求停止")
		}
	}
	err := saveRun(ctx, s.db, r)
	if err == nil {
		s.changed("workflows")
	}
	return err
}

func saveRun(ctx context.Context, ex execer, r *WorkflowRun) error {
	r.TeamPhase = ""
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
	_, err = ex.ExecContext(ctx, `INSERT INTO workflow_runs(id,state,updated_at,active_task,data) VALUES(?,?,?,?,?)
 ON CONFLICT(id) DO UPDATE SET state=excluded.state,updated_at=excluded.updated_at,active_task=excluded.active_task,data=excluded.data`, r.ID, r.State, r.UpdatedAt.UnixMilli(), active, string(data))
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

type recordReader interface {
	QueryContext(context.Context, string, ...any) (*sql.Rows, error)
	QueryRowContext(context.Context, string, ...any) *sql.Row
}

func listRecords[T any](ctx context.Context, db recordReader, query string, args ...any) ([]T, error) {
	rows, err := db.QueryContext(ctx, query, args...)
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

const waitingWorkflowRows = ` FROM workflow_runs w LEFT JOIN tasks t ON t.id=w.active_task
 WHERE w.state IN ('waiting','draft','uncertain')
 OR (w.state='running' AND json_extract(NULLIF(t.team,''),'$.phase')='plan_ready')`

func (s *Store) WaitingWorkflows(ctx context.Context) (int, error) {
	var count int
	err := s.db.QueryRowContext(ctx, "SELECT COUNT(*)"+waitingWorkflowRows).Scan(&count)
	return count, err
}

// The inbox needs only counts. Do not ship workflow instructions or results
// to the messages page, and never group conversations by display title.
func (s *Store) WorkflowInbox(ctx context.Context) (map[string]int, error) {
	rows, err := s.db.QueryContext(ctx, `SELECT COALESCE(json_extract(w.data,'$.conversation_id'),''),COUNT(*)`+waitingWorkflowRows+" GROUP BY 1")
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	counts := map[string]int{}
	for rows.Next() {
		var id string
		var count int
		if err := rows.Scan(&id, &count); err != nil {
			return nil, err
		}
		if id != "" {
			counts[id] = count
		}
	}
	return counts, rows.Err()
}

func (s *Store) SendingWorkflowIDs(ctx context.Context) ([]string, error) {
	rows, err := s.db.QueryContext(ctx, "SELECT id FROM workflow_runs WHERE state='sending'")
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var ids []string
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			return nil, err
		}
		ids = append(ids, id)
	}
	return ids, rows.Err()
}

// CommitScheduledRun advances the clock and reserves the run in one transaction.
// Comparing the persisted deadline also rejects a stale tick after pause or edit.
func (s *Store) CommitScheduledRun(ctx context.Context, t Template, r *WorkflowRun) (bool, error) {
	s.wmu.Lock()
	defer s.wmu.Unlock()
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return false, err
	}
	defer tx.Rollback()
	current, err := readRecord[Template](tx.QueryRowContext(ctx, "SELECT data FROM templates WHERE id=?", t.ID))
	if err != nil {
		return false, err
	}
	if current.Paused || current.NextAt == nil || r.ScheduledAt == nil || !current.NextAt.Equal(*r.ScheduledAt) {
		return false, nil
	}
	data, err := json.Marshal(t)
	if err != nil {
		return false, err
	}
	if _, err = tx.ExecContext(ctx, "UPDATE templates SET data=? WHERE id=?", string(data), t.ID); err != nil {
		return false, err
	}
	if err = saveRun(ctx, tx, r); err != nil {
		return false, err
	}
	if err = tx.Commit(); err != nil {
		return false, err
	}
	s.changed("workflows")
	return true, nil
}
