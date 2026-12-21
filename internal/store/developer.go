package store

import (
	"context"
	"crypto/rand"
	"database/sql"
	"errors"
	"time"
)

const devSchema = `
CREATE TABLE IF NOT EXISTS dev_sources(
 repo TEXT PRIMARY KEY,mode TEXT NOT NULL,agent TEXT NOT NULL,paused INTEGER NOT NULL,poll INTEGER NOT NULL,
 secret TEXT NOT NULL,watermark INTEGER NOT NULL,checked INTEGER NOT NULL,problem TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS dev_events(
 id TEXT PRIMARY KEY,repo TEXT NOT NULL,thread TEXT NOT NULL,kind TEXT NOT NULL,title TEXT NOT NULL,detail TEXT NOT NULL,url TEXT NOT NULL,
 mode TEXT NOT NULL,agent TEXT NOT NULL,created INTEGER NOT NULL,state TEXT NOT NULL,
 task TEXT NOT NULL DEFAULT '',problem TEXT NOT NULL DEFAULT '',run TEXT NOT NULL DEFAULT '');
CREATE TABLE IF NOT EXISTS dev_readonly_tasks(id TEXT PRIMARY KEY);
CREATE TRIGGER IF NOT EXISTS dev_record_dispatch AFTER UPDATE OF task ON dev_events
 WHEN new.task<>'' BEGIN INSERT OR IGNORE INTO dev_readonly_tasks VALUES(new.task); END;
CREATE INDEX IF NOT EXISTS dev_state ON dev_events(state,created);
CREATE INDEX IF NOT EXISTS dev_thread ON dev_events(repo,thread,created);
`

type DevSource struct {
	Repo      string `json:"repo"`
	Mode      string `json:"mode"`
	Agent     string `json:"agent"`
	Paused    bool   `json:"paused"`
	Poll      bool   `json:"poll"`
	Secret    string `json:"-"`
	Watermark int64  `json:"-"`
	Checked   int64  `json:"checked"`
	Problem   string `json:"problem"`
}
type DevEvent struct {
	ID        string `json:"id"`
	Repo      string `json:"repo"`
	Thread    string `json:"thread"`
	Kind      string `json:"kind"`
	Title     string `json:"title"`
	Detail    string `json:"detail"`
	URL       string `json:"url"`
	Mode      string `json:"mode"`
	Agent     string `json:"agent"`
	Created   int64  `json:"created"`
	State     string `json:"state"`
	Task      string `json:"task"`
	Problem   string `json:"problem"`
	Run       string `json:"run"`
	TaskState string `json:"task_state"`
}

func (s *Store) SaveDevSource(ctx context.Context, d DevSource, rotate bool) (string, error) {
	s.wmu.Lock()
	defer s.wmu.Unlock()
	secret := rand.Text()
	var saved string
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return "", err
	}
	defer tx.Rollback()
	err = tx.QueryRowContext(ctx, `INSERT INTO dev_sources VALUES(?,?,?,?,?,?,?,0,'') ON CONFLICT(repo) DO UPDATE SET
 mode=excluded.mode,agent=excluded.agent,paused=excluded.paused,poll=excluded.poll,
 watermark=CASE WHEN excluded.poll<>poll OR excluded.paused<>paused THEN excluded.watermark ELSE watermark END,
 secret=CASE WHEN ? THEN excluded.secret ELSE secret END RETURNING secret`, d.Repo, d.Mode, d.Agent, d.Paused, d.Poll, secret, time.Now().UnixMilli(), rotate).Scan(&saved)
	if err != nil {
		return "", err
	}
	// A change of policy must never strand a queued event or silently repurpose it.
	if _, err = tx.ExecContext(ctx, "UPDATE dev_events SET state='notice',agent='',mode='notify' WHERE repo=? AND state='queued' AND (mode<>? OR agent<>?)", d.Repo, d.Mode, d.Agent); err != nil {
		return "", err
	}
	if err = tx.Commit(); err != nil || saved != secret {
		return "", err
	}
	return saved, nil
}

func (s *Store) DevSources(ctx context.Context) ([]DevSource, error) {
	rows, err := s.db.QueryContext(ctx, "SELECT * FROM dev_sources ORDER BY repo")
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []DevSource{}
	for rows.Next() {
		var d DevSource
		if err = rows.Scan(&d.Repo, &d.Mode, &d.Agent, &d.Paused, &d.Poll, &d.Secret, &d.Watermark, &d.Checked, &d.Problem); err != nil {
			return nil, err
		}
		out = append(out, d)
	}
	return out, rows.Err()
}
func (s *Store) DevChecked(ctx context.Context, d DevSource, until int64, problem string) error {
	_, err := s.db.ExecContext(ctx, "UPDATE dev_sources SET checked=?,problem=?,watermark=? WHERE repo=? AND watermark=?", time.Now().UnixMilli(), problem, until, d.Repo, d.Watermark)
	return err
}
func (s *Store) AddDevEvent(ctx context.Context, e DevEvent) (bool, error) {
	res, err := s.db.ExecContext(ctx, `INSERT OR IGNORE INTO dev_events(id,repo,thread,kind,title,detail,url,mode,agent,created,state)
 SELECT ?,repo,?,?,?,?,?,mode,agent,?,CASE WHEN mode='notify' THEN 'notice' ELSE 'queued' END FROM dev_sources WHERE repo=? AND paused=0`,
		e.ID, e.Thread, e.Kind, e.Title, e.Detail, e.URL, time.Now().UnixMilli(), e.Repo)
	if err != nil {
		return false, err
	}
	n, err := res.RowsAffected()
	if n > 0 {
		s.changed("dev")
	}
	return n > 0, err
}

const devSelect = `SELECT e.*,coalesce(t.status,'') FROM dev_events e LEFT JOIN tasks t ON t.id=e.task `

func scanDev(row interface{ Scan(...any) error }) (e DevEvent, err error) {
	err = row.Scan(&e.ID, &e.Repo, &e.Thread, &e.Kind, &e.Title, &e.Detail, &e.URL, &e.Mode, &e.Agent, &e.Created, &e.State, &e.Task, &e.Problem, &e.Run, &e.TaskState)
	return
}
func (s *Store) DevEvents(ctx context.Context, queue bool) ([]DevEvent, error) {
	q := "ORDER BY e.created DESC,e.rowid DESC LIMIT 150"
	if queue {
		q = `JOIN dev_sources d ON d.repo=e.repo WHERE e.state='queued' AND d.paused=0 AND d.mode=e.mode AND d.agent=e.agent AND (e.mode<>'agent' OR NOT EXISTS(SELECT 1 FROM dev_events prior WHERE prior.repo=e.repo AND prior.thread=e.thread AND prior.state='queued' AND prior.rowid<e.rowid)) ORDER BY e.created,e.rowid LIMIT 50`
	}
	rows, err := s.db.QueryContext(ctx, devSelect+q)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []DevEvent{}
	for rows.Next() {
		e, err := scanDev(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, e)
	}
	return out, rows.Err()
}
func (s *Store) DevEvent(ctx context.Context, id string) (DevEvent, error) {
	return scanDev(s.db.QueryRowContext(ctx, devSelect+" WHERE e.id=?", id))
}
func (s *Store) DevThreadTask(ctx context.Context, e DevEvent) (string, error) {
	var id string
	err := s.db.QueryRowContext(ctx, `SELECT task FROM dev_events WHERE repo=? AND thread=? AND agent=? AND mode='agent' AND task<>'' AND state IN ('sent','sending','archived') ORDER BY created DESC,rowid DESC LIMIT 1`, e.Repo, e.Thread, e.Agent).Scan(&id)
	if errors.Is(err, sql.ErrNoRows) {
		return "", nil
	}
	return id, err
}
func (s *Store) DevTransition(ctx context.Context, e DevEvent, from string) error {
	res, err := s.db.ExecContext(ctx, `UPDATE dev_events SET state=?,task=?,problem=?,run=?,mode=?,agent=? WHERE id=? AND state=? AND run=''`, e.State, e.Task, e.Problem, e.Run, e.Mode, e.Agent, e.ID, from)
	if err != nil {
		return err
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return errors.New("事件已处理，请刷新")
	}
	s.changed("dev")
	return nil
}
func (s *Store) StudioCounts(ctx context.Context) (memory, dev int, err error) {
	err = s.db.QueryRowContext(ctx, "SELECT (SELECT count(*) FROM knowledge WHERE state='pending'),(SELECT count(*) FROM dev_events WHERE state IN ('failed','notice','sending') AND run='')").Scan(&memory, &dev)
	return
}

func (s *Store) ReserveReadOnlyTask(ctx context.Context, id string) error {
	s.wmu.Lock()
	defer s.wmu.Unlock()
	_, err := s.db.ExecContext(ctx, "INSERT OR IGNORE INTO dev_readonly_tasks(id) VALUES(?)", id)
	return err
}

func (s *Store) IsReadOnlyTask(ctx context.Context, id string) (bool, error) {
	var yes bool
	err := s.db.QueryRowContext(ctx, "SELECT EXISTS(SELECT 1 FROM dev_readonly_tasks WHERE id=? UNION ALL SELECT 1 FROM memory_digests WHERE id=? UNION ALL SELECT 1 FROM library_reports WHERE task=?)", id, id, id).Scan(&yes)
	return yes, err
}
