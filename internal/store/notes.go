package store

import (
	"context"
	"database/sql"
	"encoding/json"
	"strings"
	"time"
)

// Notes (便签) are the work items of the main session (小刺): one note is one
// thing the hedgehog handed to an agent, with the criteria it will review
// against. A note runs as an ordinary task (TaskID); reworks continue the
// same task session. Notes belong to the hub, not to a main session, so a
// handoff to a new main session keeps them as they are.
const noteSchema = `
CREATE TABLE IF NOT EXISTS notes (
  id TEXT PRIMARY KEY,
  main_id TEXT NOT NULL DEFAULT '',
  task_id TEXT NOT NULL DEFAULT '',
  title TEXT NOT NULL,
  instruction TEXT NOT NULL DEFAULT '',
  done_when TEXT NOT NULL DEFAULT '[]',
  agent TEXT NOT NULL DEFAULT '',
  state TEXT NOT NULL,
  outcome TEXT NOT NULL DEFAULT '',
  round INTEGER NOT NULL DEFAULT 0,
  reason TEXT NOT NULL DEFAULT '',
  checks TEXT NOT NULL DEFAULT '[]',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  closed_at INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS notes_state ON notes(state, updated_at DESC);
CREATE INDEX IF NOT EXISTS notes_task ON notes(task_id);
`

// Note states.
const (
	NoteRunning   = "running"    // the agent is working on it (or waiting on an approval)
	NoteReview    = "review"     // the agent finished a turn; 小刺 has to review it
	NoteNeedsUser = "needs_user" // only the user can move it on
	NoteClosed    = "closed"
)

// Note outcomes (closed notes).
const (
	OutcomeAccepted  = "accepted"
	OutcomeCancelled = "cancelled"
)

// Check is one acceptance criterion as 小刺 judged it in its last review.
type Check struct {
	Criterion string `json:"criterion"`
	Met       bool   `json:"met"`
	Evidence  string `json:"evidence,omitempty"`
}

// Note is one work item of the main session.
type Note struct {
	ID          string     `json:"id"`
	MainID      string     `json:"main_id"`
	TaskID      string     `json:"task_id"`
	Title       string     `json:"title"`
	Instruction string     `json:"instruction"`
	DoneWhen    []string   `json:"done_when"`
	Agent       string     `json:"agent"`
	State       string     `json:"state"`
	Outcome     string     `json:"outcome,omitempty"`
	Round       int        `json:"round"` // reworks so far
	Reason      string     `json:"reason,omitempty"`
	Checks      []Check    `json:"checks"`
	CreatedAt   time.Time  `json:"created_at"`
	UpdatedAt   time.Time  `json:"updated_at"`
	ClosedAt    *time.Time `json:"closed_at,omitempty"`
}

func (s *Store) migrateNotes() error {
	_, err := s.db.Exec(noteSchema)
	return err
}

func jsonText(v any) string {
	b, _ := json.Marshal(v)
	return string(b)
}

// CreateNote inserts a note.
func (s *Store) CreateNote(ctx context.Context, n Note) error {
	s.wmu.Lock()
	defer s.wmu.Unlock()
	now := time.Now().UnixMilli()
	if n.DoneWhen == nil {
		n.DoneWhen = []string{}
	}
	if n.Checks == nil {
		n.Checks = []Check{}
	}
	_, err := s.db.ExecContext(ctx, `INSERT INTO notes (id, main_id, task_id, title, instruction, done_when, agent, state, outcome, round, reason, checks, created_at, updated_at)
VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		n.ID, n.MainID, n.TaskID, n.Title, n.Instruction, jsonText(n.DoneWhen), n.Agent, n.State, n.Outcome, n.Round, n.Reason, jsonText(n.Checks), now, now)
	if err == nil {
		s.changed("notes")
	}
	return err
}

// NotePatch updates selected fields; nil means unchanged.
type NotePatch struct {
	MainID, TaskID, State, Outcome, Reason *string
	Round                                  *int
	Checks                                 *[]Check
}

// UpdateNote applies a patch. Moving to NoteClosed stamps closed_at.
func (s *Store) UpdateNote(ctx context.Context, id string, p NotePatch) error {
	s.wmu.Lock()
	defer s.wmu.Unlock()
	now := time.Now().UnixMilli()
	sets := []string{"updated_at = ?"}
	args := []any{now}
	add := func(col string, v any) { sets = append(sets, col+" = ?"); args = append(args, v) }
	if p.MainID != nil {
		add("main_id", *p.MainID)
	}
	if p.TaskID != nil {
		add("task_id", *p.TaskID)
	}
	if p.State != nil {
		add("state", *p.State)
		if *p.State == NoteClosed {
			add("closed_at", now)
		}
	}
	if p.Outcome != nil {
		add("outcome", *p.Outcome)
	}
	if p.Reason != nil {
		add("reason", *p.Reason)
	}
	if p.Round != nil {
		add("round", *p.Round)
	}
	if p.Checks != nil {
		add("checks", jsonText(*p.Checks))
	}
	args = append(args, id)
	res, err := s.db.ExecContext(ctx, `UPDATE notes SET `+strings.Join(sets, ", ")+` WHERE id = ?`, args...)
	if err != nil {
		return err
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return sql.ErrNoRows
	}
	s.changed("notes")
	return nil
}

const noteCols = `id, main_id, task_id, title, instruction, done_when, agent, state, outcome, round, reason, checks, created_at, updated_at, closed_at`

func scanNote(sc interface{ Scan(...any) error }) (Note, error) {
	var n Note
	var doneWhen, checks string
	var created, updated, closed int64
	err := sc.Scan(&n.ID, &n.MainID, &n.TaskID, &n.Title, &n.Instruction, &doneWhen, &n.Agent, &n.State, &n.Outcome, &n.Round, &n.Reason, &checks, &created, &updated, &closed)
	if err != nil {
		return n, err
	}
	_ = json.Unmarshal([]byte(doneWhen), &n.DoneWhen)
	_ = json.Unmarshal([]byte(checks), &n.Checks)
	if n.DoneWhen == nil {
		n.DoneWhen = []string{}
	}
	if n.Checks == nil {
		n.Checks = []Check{}
	}
	n.CreatedAt, n.UpdatedAt = fromMS(created), fromMS(updated)
	if closed > 0 {
		at := fromMS(closed)
		n.ClosedAt = &at
	}
	return n, nil
}

// GetNote loads one note.
func (s *Store) GetNote(ctx context.Context, id string) (Note, error) {
	return scanNote(s.db.QueryRowContext(ctx, `SELECT `+noteCols+` FROM notes WHERE id = ?`, id))
}

// NoteByTask finds the note a task runs, if any.
func (s *Store) NoteByTask(ctx context.Context, taskID string) (Note, error) {
	return scanNote(s.db.QueryRowContext(ctx, `SELECT `+noteCols+` FROM notes WHERE task_id = ? ORDER BY created_at DESC LIMIT 1`, taskID))
}

// ListNotes returns every open note plus the most recently closed ones.
func (s *Store) ListNotes(ctx context.Context, closedLimit int) ([]Note, error) {
	rows, err := s.db.QueryContext(ctx, `SELECT `+noteCols+` FROM (
  SELECT * FROM notes WHERE state != ?
  UNION ALL
  SELECT * FROM (SELECT * FROM notes WHERE state = ? ORDER BY closed_at DESC LIMIT ?)
) ORDER BY updated_at DESC`, NoteClosed, NoteClosed, closedLimit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []Note
	for rows.Next() {
		n, err := scanNote(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, n)
	}
	return out, rows.Err()
}

// OpenNotes returns notes that are not closed, oldest first.
func (s *Store) OpenNotes(ctx context.Context) ([]Note, error) {
	rows, err := s.db.QueryContext(ctx, `SELECT `+noteCols+` FROM notes WHERE state != ? ORDER BY created_at`, NoteClosed)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []Note
	for rows.Next() {
		n, err := scanNote(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, n)
	}
	return out, rows.Err()
}

// NoteCounts: open notes needing the user, and open notes overall.
func (s *Store) NoteCounts(ctx context.Context) (needsUser, open int, err error) {
	err = s.db.QueryRowContext(ctx, `SELECT COALESCE(SUM(state = ?), 0), COUNT(*) FROM notes WHERE state != ?`, NoteNeedsUser, NoteClosed).Scan(&needsUser, &open)
	return
}
