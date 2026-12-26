package store

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/yintamaa/life-agent/pkg/priority"
)

const taskSchema = `
CREATE TABLE IF NOT EXISTS tasks (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  instruction TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL,
  node TEXT NOT NULL,
  workspace TEXT NOT NULL,
  runtime TEXT NOT NULL,
  model TEXT NOT NULL DEFAULT '',
  effort TEXT NOT NULL DEFAULT '',
  workspace_effort TEXT NOT NULL DEFAULT '',
  conversation_id TEXT NOT NULL DEFAULT '',
  session_id TEXT NOT NULL DEFAULT '',
  workdir TEXT NOT NULL DEFAULT '',
  result TEXT NOT NULL DEFAULT '',
  error TEXT NOT NULL DEFAULT '',
  cost_usd REAL NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  change_seq INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS tasks_updated ON tasks(updated_at DESC);

CREATE TABLE IF NOT EXISTS task_pending_input (task_id TEXT PRIMARY KEY, payload BLOB NOT NULL);
CREATE TABLE IF NOT EXISTS task_restart (task_id TEXT PRIMARY KEY, payload BLOB NOT NULL);

CREATE TABLE IF NOT EXISTS task_events (
  task_id TEXT NOT NULL,
  seq INTEGER NOT NULL,
  type TEXT NOT NULL,
  payload TEXT NOT NULL,
  at INTEGER NOT NULL,
  PRIMARY KEY (task_id, seq)
);
CREATE INDEX IF NOT EXISTS task_dialogue_order ON task_events(at,task_id,seq) WHERE type IN ('user','text','result','error');
CREATE INDEX IF NOT EXISTS task_usage_at ON task_events(at) WHERE type IN ('result','usage');
CREATE INDEX IF NOT EXISTS task_memory_at ON task_events(at) WHERE type='memory_context';

CREATE TABLE IF NOT EXISTS approvals (
  id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL,
  tool TEXT NOT NULL,
  input TEXT NOT NULL,
  reason TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'pending',
  decided_by TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  decided_at INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS approvals_task ON approvals(task_id);
`

// Task statuses.
const (
	TaskQueued   = "queued"
	TaskRunning  = "running"
	TaskWaiting  = "waiting_approval"
	TaskIdle     = "idle" // turn finished; can continue with follow-up input
	TaskFailed   = "failed"
	TaskCanceled = "cancelled"
	TaskDone     = "done" // user closed it
)

// Task is one unit of work handed to an agent.
type Task struct {
	Automatic        bool      `json:"automatic,omitempty"`
	ID               string    `json:"id"`
	Title            string    `json:"title"`
	Agent            string    `json:"agent"` // preset name, "" = custom
	Instruction      string    `json:"instruction"`
	Status           string    `json:"status"`
	Node             string    `json:"node"`
	Workspace        string    `json:"workspace"`
	Runtime          string    `json:"runtime"`
	Model            string    `json:"model"`
	Effort           string    `json:"effort,omitempty"`
	WorkspaceEffort  string    `json:"workspace_effort,omitempty"` // last turn, never a user override
	ConversationID   string    `json:"conversation_id"`
	SessionID        string    `json:"session_id"`
	Workdir          string    `json:"workdir"`
	Result           string    `json:"result"`
	Error            string    `json:"error"`
	CostUSD          float64   `json:"cost_usd"`
	CreatedAt        time.Time `json:"created_at"`
	UpdatedAt        time.Time `json:"updated_at"`
	PendingApprovals int       `json:"pending_approvals"`
	// ParentID: the team lead this task was dispatched by ("" = standalone).
	ParentID string `json:"parent_id,omitempty"`
	// Team: set on team leads and their subtasks.
	Team *Team `json:"team,omitempty"`
	// Activity: what the agent is doing right now, in a few words ("改 work.go"),
	// from its latest tool call; cleared when it writes text or the turn ends.
	Activity   string     `json:"activity,omitempty"`
	ActivityAt *time.Time `json:"activity_at,omitempty"`
	// TurnAt: when the current (or last) turn started running.
	TurnAt *time.Time `json:"turn_at,omitempty"`
}

// Team roles and lead phases.
const (
	TeamLead = "lead"
	TeamSub  = "sub"
	TeamMain = "main" // the main session (小刺), see work/assistant.go
	TeamNote = "note" // a task that runs one of 小刺's notes

	PhasePlanning       = "planning"        // lead is working out a plan
	PhasePlanReady      = "plan_ready"      // plan stored, waiting for the user to start it
	PhaseRunning        = "running"         // subtasks of the current round are out
	PhaseSummarizing    = "summarizing"     // lead is reading the round's results
	PhaseSummaryPending = "summary_pending" // round finished but the lead couldn't take it yet
	PhaseDone           = "done"
	PhaseStopped        = "stopped"
)

// ModelChoice applies to one main-session turn. WorkspaceEffort is a
// server-captured snapshot for queued messages and retries, not user input.
type ModelChoice struct {
	Model           string `json:"model"`
	Effort          string `json:"effort"`
	WorkspaceEffort string `json:"workspace_effort,omitempty"`
}

func (c ModelChoice) EffectiveEffort() string {
	if c.Effort != "" {
		return c.Effort
	}
	return c.WorkspaceEffort
}

// MainSession remembers a parked native session. IDs are runtime-specific.
type MainSession struct {
	Runtime   string      `json:"runtime"`
	SessionID string      `json:"session_id"`
	Choice    ModelChoice `json:"choice"`
}

// Team is the agent-team state of a lead (phase, plan) or a subtask (round).
type Team struct {
	Tier         string         `json:"tier,omitempty"`
	RouteReason  string         `json:"route_reason,omitempty"`
	ReviewLesson string         `json:"review_lesson,omitempty"`
	Goal         *AssistantGoal `json:"goal,omitempty"`
	ReviewResult int64          `json:"review_result,omitempty"`
	RoleID       string         `json:"role_id,omitempty"`
	RoleName     string         `json:"role_name,omitempty"`
	ReviewOf     string         `json:"review_of,omitempty"`
	// A lead reply was committed before its plan or summary was applied.
	PendingOutcome bool      `json:"pending_outcome,omitempty"`
	RoundSize      int       `json:"round_size,omitempty"` // number approved for the current round
	Name           string    `json:"name,omitempty"`
	Members        []string  `json:"members,omitempty"`
	Role           string    `json:"role"`
	Phase          string    `json:"phase,omitempty"`
	Round          int       `json:"round,omitempty"`
	MaxRounds      int       `json:"max_rounds,omitempty"`
	AutoStart      bool      `json:"auto_start,omitempty"`
	Fixes          int       `json:"fixes,omitempty"`   // automatic "your plan is invalid" retries used
	PlanID         string    `json:"plan_id,omitempty"` // issued by the hub for the displayed plan
	Plan           *TeamPlan `json:"plan,omitempty"`

	// Main session (Role == TeamMain) only.
	Questions   map[string]string      `json:"questions,omitempty"`
	Parked      *MainSession           `json:"parked,omitempty"` // older hubs saved one inactive session
	Sessions    map[string]MainSession `json:"sessions,omitempty"`
	Briefing    string                 `json:"runtime_briefing,omitempty"` // held until the new runtime answers
	Selection   ModelChoice            `json:"selection,omitzero"`         // active or last dispatched turn
	InboxModels []ModelChoice          `json:"inbox_models,omitempty"`     // one per waiting message
	Priorities  priority.Queue         `json:"priorities,omitzero"`        // checked drafts from Today
	Generation  int                    `json:"generation,omitempty"`       // 第几代小刺
	Turns       int                    `json:"turns,omitempty"`            // turns run so far (drives the handoff hint)
	Inbox       []string               `json:"inbox,omitempty"`            // user messages waiting for the current turn to end
	Signals     []string               `json:"signals,omitempty"`          // supervision lines not yet delivered
	Retired     bool                   `json:"retired,omitempty"`          // replaced by a newer generation
	// Problems with its last action block, handed back on the next turn.
	ActionErrors []string `json:"action_errors,omitempty"`
	// Awaiting: a turn was started whose answer (action block) hasn't been
	// applied yet. 小刺 counts as busy until it has, so a new turn can't
	// start in between and lose the old one's actions.
	Awaiting bool `json:"awaiting,omitempty"`
	// What the turn in flight was given, kept until it answers: if it never
	// reached the node (hub stopped in between) it goes back to the queue.
	InFlightInbox   []string `json:"inflight_inbox,omitempty"`
	InFlightSignals []string `json:"inflight_signals,omitempty"`
	// AppliedResult is the seq of the last "result" event whose actions were
	// applied. Recorded before applying: a crash halfway loses the rest of
	// that answer's actions rather than dispatching any of them twice.
	AppliedResult int64 `json:"applied_result,omitempty"`
	TurnRetries   int   `json:"turn_retries,omitempty"` // unanswered turns in a row whose messages were requeued
}

// TeamPlan is what a lead proposes for the next round.
type TeamPlan struct {
	Summary  string     `json:"summary,omitempty"`
	Subtasks []PlanItem `json:"subtasks"`
	Errors   []string   `json:"errors,omitempty"`
}

// PlanItem is one subtask of a plan.
type PlanItem struct {
	Agent       string `json:"agent"`
	Title       string `json:"title"`
	Instruction string `json:"instruction"`
}

// TaskEvent is one item of a task's event stream.
type TaskEvent struct {
	Seq     int64           `json:"seq"`
	Type    string          `json:"type"`
	Payload json.RawMessage `json:"payload"`
	At      time.Time       `json:"at"`
}

// Approval is a tool call waiting for (or decided by) a human.
type Approval struct {
	ID        string    `json:"id"`
	TaskID    string    `json:"task_id"`
	TaskTitle string    `json:"task_title,omitempty"`
	Tool      string    `json:"tool"`
	Input     string    `json:"input"`
	Reason    string    `json:"reason"`
	Status    string    `json:"status"` // pending | allowed | denied | expired
	DecidedBy string    `json:"decided_by"`
	CreatedAt time.Time `json:"created_at"`
	ExpiresAt time.Time `json:"expires_at"`
}

// ErrAlreadyDecided: another device decided first.
var ErrAlreadyDecided = errors.New("已被处理")

func (s *Store) migrateTasks() error {
	_, err := s.db.Exec(taskSchema)
	return err
}

// CreateTask inserts a task.
func (s *Store) CreateTask(ctx context.Context, t Task) error {
	return s.CreateLinkedTask(ctx, t, "")
}

// CreateLinkedTask records the association before dispatch, without changing completion.
func (s *Store) CreateLinkedTask(ctx context.Context, t Task, personalID string) error {
	return s.createLinkedTask(ctx, t, personalID, nil)
}

func (s *Store) createLinkedTask(ctx context.Context, t Task, personalID string, draft map[string]any) error {
	s.wmu.Lock()
	defer s.wmu.Unlock()
	now := time.Now().UnixMilli()
	team, err := teamJSON(t.Team)
	if err != nil {
		return err
	}
	exec := s.db.ExecContext
	var tx *sql.Tx
	if personalID != "" || draft != nil {
		tx, err = s.db.BeginTx(ctx, nil)
		if err != nil {
			return err
		}
		defer tx.Rollback()
		exec = tx.ExecContext
	}
	if personalID != "" {
		result, err := tx.ExecContext(ctx, `INSERT INTO personal_links SELECT id,? FROM personal_todos WHERE id=? AND done=0`, t.ID, personalID)
		if err != nil {
			return err
		}
		if n, err := result.RowsAffected(); err != nil || n != 1 {
			return fmt.Errorf("待办不存在或已完成")
		}
	}
	_, err = exec(ctx, `INSERT INTO tasks (automatic, id, title, agent, instruction, status, node, workspace, runtime, model, effort, workspace_effort, conversation_id, parent_id, team, error, created_at, updated_at, change_seq)
VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		t.Automatic, t.ID, t.Title, t.Agent, t.Instruction, t.Status, t.Node, t.Workspace, t.Runtime, t.Model, t.Effort, t.WorkspaceEffort, t.ConversationID, t.ParentID, team, t.Error, now, now, s.nextSeq())
	if err == nil && draft != nil {
		err = linkPriorityInput(ctx, tx, t.ID, *t.Team.Priorities.Active, draft)
	}
	if err == nil && tx != nil {
		err = tx.Commit()
	}
	if err == nil {
		s.changed("tasks")
	}
	return err
}

func teamJSON(t *Team) (string, error) {
	if t == nil {
		return "", nil
	}
	b, err := json.Marshal(t)
	return string(b), err
}

// TaskPatch updates selected fields; nil means unchanged.
type TaskPatch struct {
	Automatic                                 *bool
	Runtime, Model, Effort, WorkspaceEffort   *string
	ConversationID                            *string
	Status, SessionID, Workdir, Result, Error *string
	CostUSD                                   *float64
	Team                                      *Team
	// Activity sets the activity line and stamps activity_at ("" clears it).
	Activity *string
	TurnAt   *time.Time
}

func sp(s string) *string { return &s }

// UpdateTask applies a patch.
func (s *Store) UpdateTask(ctx context.Context, id string, p TaskPatch) error {
	s.wmu.Lock()
	defer s.wmu.Unlock()
	err := s.updateTaskLocked(ctx, s.db, id, p)
	if err == nil {
		s.changed("tasks")
	}
	return err
}

// ResumeApprovedTurn must not resurrect a completed task if the native
// runtime finished before the device that answered its approval returned.
func (s *Store) ResumeApprovedTurn(ctx context.Context, id, activity string) error {
	s.wmu.Lock()
	defer s.wmu.Unlock()
	now := time.Now().UnixMilli()
	res, err := s.db.ExecContext(ctx, `UPDATE tasks SET status=?,activity=?,activity_at=?,updated_at=?,change_seq=?
 WHERE id=? AND status=? AND NOT EXISTS (SELECT 1 FROM approvals WHERE task_id=? AND status='pending' AND expires_at>?)`, TaskRunning, activity, now, now, s.nextSeq(), id, TaskWaiting, id, now)
	if err != nil {
		return err
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return sql.ErrNoRows
	}
	s.changed("tasks")
	return nil
}

type execer interface {
	ExecContext(ctx context.Context, q string, args ...any) (sql.Result, error)
}

func (s *Store) updateTaskLocked(ctx context.Context, ex execer, id string, p TaskPatch) error {
	sets := []string{"updated_at = ?", "change_seq = ?"}
	args := []any{time.Now().UnixMilli(), s.nextSeq()}
	add := func(col string, v any) { sets = append(sets, col+" = ?"); args = append(args, v) }
	if p.Status != nil {
		add("status", *p.Status)
	}
	if p.Automatic != nil {
		add("automatic", *p.Automatic)
	}
	if p.ConversationID != nil {
		add("conversation_id", *p.ConversationID)
	}
	if p.Runtime != nil {
		add("runtime", *p.Runtime)
	}
	if p.WorkspaceEffort != nil {
		add("workspace_effort", *p.WorkspaceEffort)
	}
	if p.Effort != nil {
		add("effort", *p.Effort)
	}
	if p.Model != nil {
		add("model", *p.Model)
	}
	if p.SessionID != nil {
		add("session_id", *p.SessionID)
	}
	if p.Workdir != nil {
		add("workdir", *p.Workdir)
	}
	if p.Result != nil {
		add("result", *p.Result)
	}
	if p.Error != nil {
		add("error", *p.Error)
	}
	if p.CostUSD != nil {
		add("cost_usd", *p.CostUSD)
	}
	if p.Activity != nil {
		add("activity", *p.Activity)
		add("activity_at", time.Now().UnixMilli())
	}
	if p.TurnAt != nil {
		add("turn_at", p.TurnAt.UnixMilli())
	}
	if p.Team != nil {
		team, err := teamJSON(p.Team)
		if err != nil {
			return err
		}
		add("team", team)
	}
	args = append(args, id)
	res, err := ex.ExecContext(ctx, `UPDATE tasks SET `+strings.Join(sets, ", ")+` WHERE id = ?`, args...)
	if err != nil {
		return err
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return sql.ErrNoRows
	}
	return nil
}

const taskCols = `t.automatic,` + taskFields
const taskFields = `t.id, t.title, t.agent, t.instruction, t.status, t.node, t.workspace, t.runtime, t.model, t.effort, t.workspace_effort, t.conversation_id, t.session_id, t.workdir, t.result, t.error, t.cost_usd, t.created_at, t.updated_at, t.parent_id, t.team, t.activity, t.activity_at, t.turn_at,
  (SELECT COUNT(*) FROM approvals a WHERE a.task_id = t.id AND a.status = 'pending' AND a.expires_at > ?)`

func scanTask(sc interface{ Scan(...any) error }) (Task, error) {
	var t Task
	var created, updated, activityAt, turnAt int64
	var team string
	err := sc.Scan(&t.Automatic, &t.ID, &t.Title, &t.Agent, &t.Instruction, &t.Status, &t.Node, &t.Workspace, &t.Runtime, &t.Model, &t.Effort, &t.WorkspaceEffort, &t.ConversationID,
		&t.SessionID, &t.Workdir, &t.Result, &t.Error, &t.CostUSD, &created, &updated, &t.ParentID, &team, &t.Activity, &activityAt, &turnAt, &t.PendingApprovals)
	t.CreatedAt, t.UpdatedAt = fromMS(created), fromMS(updated)
	if activityAt > 0 {
		at := fromMS(activityAt)
		t.ActivityAt = &at
	}
	if turnAt > 0 {
		at := fromMS(turnAt)
		t.TurnAt = &at
	}
	if err == nil && team != "" {
		t.Team = &Team{}
		if jerr := json.Unmarshal([]byte(team), t.Team); jerr != nil {
			return t, fmt.Errorf("task %s team: %w", t.ID, jerr)
		}
	}
	return t, err
}

// GetTask loads one task.
func (s *Store) GetTask(ctx context.Context, id string) (Task, error) {
	return scanTask(s.db.QueryRowContext(ctx, `SELECT `+taskCols+` FROM tasks t WHERE t.id = ?`, time.Now().UnixMilli(), id))
}

// ListTasks lists tasks, newest activity first. status "" = all, "active" =
// not done/cancelled.
func (s *Store) ListTasks(ctx context.Context, status string, limit int) ([]Task, error) {
	return s.TasksByOrigin(ctx, status, limit, "")
}

// TasksByOrigin applies the source before the limit so frequent timers cannot evict manual work.
func (s *Store) TasksByOrigin(ctx context.Context, status string, limit int, origin string) ([]Task, error) {
	if limit <= 0 || limit > 500 {
		limit = 100
	}
	where, args, order := "1=1", []any{time.Now().UnixMilli()}, "t.updated_at DESC"
	switch status {
	case "":
	case "active":
		where = "t.status NOT IN ('done', 'cancelled')"
		// Live tasks first, so a long-waiting approval is never cut off by the limit.
		order = "CASE WHEN t.status IN ('running', 'queued', 'waiting_approval') THEN 0 ELSE 1 END, t.updated_at DESC"
	default:
		where = "t.status = ?"
		args = append(args, status)
	}
	columns := taskCols
	switch origin {
	case "manual", "automatic":
		columns = automaticSessionSQL + "," + taskFields
		where += " AND " + automaticSessionSQL + "=?"
		args = append(args, origin == "automatic")
	case "approvals":
		columns = automaticSessionSQL + "," + taskFields
		where += " AND EXISTS (SELECT 1 FROM approvals a WHERE a.task_id=t.id AND a.status='pending' AND a.expires_at>?)"
		args = append(args, args[0])
	}
	args = append(args, limit)
	rows, err := s.db.QueryContext(ctx, `SELECT `+columns+` FROM tasks t WHERE `+where+` ORDER BY `+order+` LIMIT ?`, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []Task{}
	for rows.Next() {
		t, err := scanTask(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, t)
	}
	return out, rows.Err()
}

// ChildTasks lists the subtasks a team lead dispatched, oldest first.
func (s *Store) ChildTasks(ctx context.Context, parentID string) ([]Task, error) {
	rows, err := s.db.QueryContext(ctx, `SELECT `+taskCols+` FROM tasks t WHERE t.parent_id = ? ORDER BY t.created_at ASC, t.id ASC`, time.Now().UnixMilli(), parentID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []Task{}
	for rows.Next() {
		t, err := scanTask(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, t)
	}
	return out, rows.Err()
}

// AppendTaskEvent stores one event (seq assigned per task) and returns it.
func (s *Store) AppendTaskEvent(ctx context.Context, taskID, typ string, payload any, at time.Time) (int64, error) {
	b, err := json.Marshal(payload)
	if err != nil {
		return 0, err
	}
	s.wmu.Lock()
	defer s.wmu.Unlock()
	seq, err := appendTaskEvent(ctx, s.db, taskID, typ, b, at)
	if err == nil {
		s.changed("tasks")
	}
	return seq, err
}

func appendTaskEvent(ctx context.Context, db recordReader, taskID, typ string, b []byte, at time.Time) (int64, error) {
	var seq int64
	err := db.QueryRowContext(ctx, `INSERT INTO task_events (task_id, seq, type, payload, at)
VALUES (?, (SELECT IFNULL(MAX(seq), 0) + 1 FROM task_events WHERE task_id = ?), ?, ?, ?) RETURNING seq`,
		taskID, taskID, typ, string(b), at.UnixMilli()).Scan(&seq)
	return seq, err
}

// TaskEvents returns events with seq > after (continuity: clients pass the
// last seq they rendered and append; a gap can't happen).
func (s *Store) TaskEvents(ctx context.Context, taskID string, after int64, limit int) ([]TaskEvent, error) {
	if limit <= 0 || limit > 2000 {
		limit = 500
	}
	rows, err := s.db.QueryContext(ctx, `SELECT seq, type, payload, at FROM task_events WHERE task_id = ? AND seq > ? ORDER BY seq ASC LIMIT ?`, taskID, after, limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []TaskEvent{}
	for rows.Next() {
		var e TaskEvent
		var p string
		var at int64
		if err := rows.Scan(&e.Seq, &e.Type, &p, &at); err != nil {
			return nil, err
		}
		e.Payload, e.At = json.RawMessage(p), fromMS(at)
		out = append(out, e)
	}
	return out, rows.Err()
}

// CreateApproval records a pending approval.
func (s *Store) CreateApproval(ctx context.Context, a Approval) error {
	s.wmu.Lock()
	defer s.wmu.Unlock()
	err := insertApproval(ctx, s.db, a)
	if err == nil {
		s.changed("tasks")
	}
	return err
}

func insertApproval(ctx context.Context, ex execer, a Approval) error {
	_, err := ex.ExecContext(ctx, `INSERT INTO approvals (id, task_id, tool, input, reason, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?)`,
		a.ID, a.TaskID, a.Tool, a.Input, a.Reason, time.Now().UnixMilli(), a.ExpiresAt.UnixMilli())
	return err
}

// DecideApproval: first decision wins. A later decision gets
// ErrAlreadyDecided plus the approval as actually decided.
func (s *Store) DecideApproval(ctx context.Context, id string, allow bool, by string) (Approval, error) {
	s.wmu.Lock()
	defer s.wmu.Unlock()
	status := "denied"
	if allow {
		status = "allowed"
	}
	now := time.Now().UnixMilli()
	res, err := s.db.ExecContext(ctx, `UPDATE approvals SET status = ?, decided_by = ?, decided_at = ?
WHERE id = ? AND status = 'pending' AND expires_at > ?`, status, by, now, id, now)
	if err != nil {
		return Approval{}, err
	}
	n, _ := res.RowsAffected()
	a, err := s.GetApproval(ctx, id)
	if err != nil {
		return a, err
	}
	if n == 0 {
		return a, ErrAlreadyDecided
	}
	s.changed("tasks")
	return a, nil
}

// ExpireApproval marks a pending approval expired (node no longer waiting).
func (s *Store) ExpireApproval(ctx context.Context, id string) error {
	s.wmu.Lock()
	defer s.wmu.Unlock()
	_, err := s.db.ExecContext(ctx, `UPDATE approvals SET status = 'expired' WHERE id = ? AND status = 'pending'`, id)
	return err
}

func (s *Store) GetApproval(ctx context.Context, id string) (Approval, error) {
	var a Approval
	var created, expires int64
	err := s.db.QueryRowContext(ctx, `SELECT a.id, a.task_id, IFNULL(t.title, ''), a.tool, a.input, a.reason, a.status, a.decided_by, a.created_at, a.expires_at
FROM approvals a LEFT JOIN tasks t ON t.id = a.task_id WHERE a.id = ?`, id).
		Scan(&a.ID, &a.TaskID, &a.TaskTitle, &a.Tool, &a.Input, &a.Reason, &a.Status, &a.DecidedBy, &created, &expires)
	a.CreatedAt, a.ExpiresAt = fromMS(created), fromMS(expires)
	if a.Status == "pending" && time.Now().After(a.ExpiresAt) {
		a.Status = "expired"
	}
	return a, err
}

// ListApprovals returns approvals; pendingOnly filters to live ones.
func (s *Store) ListApprovals(ctx context.Context, taskID string, pendingOnly bool) ([]Approval, error) {
	conds, args := []string{"1=1"}, []any{}
	if taskID != "" {
		conds, args = append(conds, "a.task_id = ?"), append(args, taskID)
	}
	if pendingOnly {
		conds, args = append(conds, "a.status = 'pending' AND a.expires_at > ?"), append(args, time.Now().UnixMilli())
	}
	rows, err := s.db.QueryContext(ctx, `SELECT a.id FROM approvals a WHERE `+strings.Join(conds, " AND ")+` ORDER BY a.created_at DESC LIMIT 200`, args...)
	if err != nil {
		return nil, err
	}
	var ids []string
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			rows.Close()
			return nil, err
		}
		ids = append(ids, id)
	}
	rows.Close()
	out := []Approval{}
	for _, id := range ids {
		a, err := s.GetApproval(ctx, id)
		if err != nil {
			return nil, fmt.Errorf("approval %s: %w", id, err)
		}
		out = append(out, a)
	}
	return out, nil
}

// WorkCounts returns (active tasks, live pending approvals) for badges.
func (s *Store) WorkCounts(ctx context.Context) (int, int, error) {
	var active, pending int
	err := s.db.QueryRowContext(ctx, `SELECT
  (SELECT COUNT(*) FROM tasks WHERE status NOT IN ('done', 'cancelled') AND team NOT LIKE '%"role":"main"%'),
  (SELECT COUNT(*) FROM approvals WHERE status = 'pending' AND expires_at > ?)`, time.Now().UnixMilli()).Scan(&active, &pending)
	return active, pending, err
}

// ExpireTaskApprovals expires all pending approvals of a task (the turn
// ended, so nobody is waiting on them any more).
func (s *Store) ExpireTaskApprovals(ctx context.Context, taskID string) error {
	s.wmu.Lock()
	defer s.wmu.Unlock()
	res, err := s.db.ExecContext(ctx, `UPDATE approvals SET status = 'expired' WHERE task_id = ? AND status = 'pending'`, taskID)
	if err != nil {
		return err
	}
	if n, _ := res.RowsAffected(); n > 0 {
		s.changed("tasks")
	}
	return nil
}

// LastEventAt is when the task last reported anything (zero if never).
func (s *Store) LastEventAt(ctx context.Context, taskID string) (time.Time, error) {
	var at sql.NullInt64
	err := s.db.QueryRowContext(ctx, `SELECT MAX(at) FROM task_events WHERE task_id = ?`, taskID).Scan(&at)
	if err != nil || !at.Valid {
		return time.Time{}, err
	}
	return fromMS(at.Int64), nil
}

// LastEventSeq is the seq of the task's latest event of type typ (0 if none).
func (s *Store) LastEventSeq(ctx context.Context, taskID, typ string) (int64, error) {
	var seq sql.NullInt64
	err := s.db.QueryRowContext(ctx, `SELECT MAX(seq) FROM task_events WHERE task_id = ? AND type = ?`, taskID, typ).Scan(&seq)
	return seq.Int64, err
}

// BusyOnNode snapshots recovery candidates before a new link accepts work.
// No pagination: older queued children must not get stuck behind newer ones.
func (s *Store) BusyOnNode(ctx context.Context, name string) (map[string]bool, error) {
	rows, err := s.db.QueryContext(ctx, `SELECT id FROM tasks WHERE node=? AND status IN (?,?,?)`, name, TaskRunning, TaskQueued, TaskWaiting)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	ids := make(map[string]bool)
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			return nil, err
		}
		ids[id] = true
	}
	return ids, rows.Err()
}

// UnsettledLeads deliberately excludes the UI's recent-task limit. A long
// disconnection can leave an old team behind hundreds of newer tasks.
func (s *Store) UnsettledLeads(ctx context.Context) ([]Task, error) {
	rows, err := s.db.QueryContext(ctx, `SELECT `+taskCols+` FROM tasks t
 WHERE t.team<>'' AND t.status<>? AND json_extract(NULLIF(t.team,''),'$.role')=?
 AND (json_extract(NULLIF(t.team,''),'$.phase') IN (?,?) OR json_extract(NULLIF(t.team,''),'$.pending_outcome')=1)`, time.Now().UnixMilli(), TaskDone, TeamLead, PhaseRunning, PhaseSummaryPending)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []Task
	for rows.Next() {
		t, err := scanTask(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, t)
	}
	return out, rows.Err()
}

// RecentDialogue excludes tool inputs, raw CLI events and errors.
func (s *Store) RecentDialogue(ctx context.Context, id string) ([]TaskEvent, error) {
	return s.DialogueThrough(ctx, id, 0)
}

// DialogueThrough excludes pending messages after a completed turn. Zero means latest.
func (s *Store) DialogueThrough(ctx context.Context, id string, through int64) ([]TaskEvent, error) {
	rows, err := s.db.QueryContext(ctx, `SELECT type,payload FROM (
 SELECT seq,type,payload FROM task_events WHERE task_id=? AND (?=0 OR seq<=?) AND type IN ('user','result')
 ORDER BY seq DESC LIMIT 6) ORDER BY seq`, id, through, through)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []TaskEvent
	for rows.Next() {
		var e TaskEvent
		var raw string
		if err := rows.Scan(&e.Type, &raw); err != nil {
			return nil, err
		}
		e.Payload = json.RawMessage(raw)
		out = append(out, e)
	}
	return out, rows.Err()
}

// AssistantTopics returns a compact index. Load transcripts only on explicit selection.
type AssistantTopic struct {
	ID      string `json:"id"`
	Title   string `json:"title"`
	Created int64  `json:"created"`
}

func (s *Store) AssistantTopics(ctx context.Context) ([]AssistantTopic, error) {
	rows, err := s.db.QueryContext(ctx, `SELECT id, substr(instruction,1,80),created_at FROM tasks
		WHERE json_extract(nullif(team,''),'$.role') = ? ORDER BY created_at DESC, id DESC`, TeamMain)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	topics := []AssistantTopic{}
	for rows.Next() {
		var t AssistantTopic
		if err := rows.Scan(&t.ID, &t.Title, &t.Created); err != nil {
			return nil, err
		}
		topics = append(topics, t)
	}
	return topics, rows.Err()
}
