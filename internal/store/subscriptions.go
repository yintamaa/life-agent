package store

import (
	"context"
	"crypto/rand"
	"database/sql"
	"errors"
	"strings"
	"time"
	"unicode/utf8"

	kb "github.com/yintamaa/life-agent/internal/knowledge"
)

// A subscription is the user's choice. A source is a concrete document or
// repository. Overlapping subscriptions share a snapshot within a project.
// Backfill existing single-source subscriptions without turning children into
// standalone subscriptions on subsequent starts.
const subscriptionSchema = `
CREATE TABLE IF NOT EXISTS library_subscriptions(
 id TEXT PRIMARY KEY,link TEXT NOT NULL,kind TEXT NOT NULL,project TEXT NOT NULL,
 disabled INTEGER DEFAULT 0,checked INTEGER DEFAULT 0,due INTEGER DEFAULT 0,
 skipped INTEGER DEFAULT 0,problem TEXT DEFAULT '', UNIQUE(link,kind,project));
CREATE TABLE IF NOT EXISTS library_members(
 subscription TEXT REFERENCES library_subscriptions(id) ON DELETE CASCADE,
 source TEXT REFERENCES library_sources(id) ON DELETE CASCADE,
 title TEXT NOT NULL,PRIMARY KEY(subscription,source));
CREATE INDEX IF NOT EXISTS library_members_source ON library_members(source);
INSERT OR IGNORE INTO library_subscriptions(id,link,kind,project,disabled)
 SELECT id,link,kind,project,disabled FROM library_sources s WHERE NOT EXISTS(SELECT 1 FROM library_members WHERE source=s.id);
INSERT OR IGNORE INTO library_members SELECT s.id,s.id,'' FROM library_sources s JOIN library_subscriptions b ON b.id=s.id;
`

func (s *Store) AddLink(ctx context.Context, d LibrarySource) (string, error) {
	link, kind, err := kb.Normalize(d.Link, d.Kind)
	if err != nil {
		return "", err
	}
	project := strings.TrimSpace(d.Project)
	if utf8.RuneCountInString(project) > 60 || strings.ContainsAny(project, " \n\r\t#\x00") {
		return "", errors.New("项目名不能含空格或 #，最多 60 字")
	}
	s.wmu.Lock()
	defer s.wmu.Unlock()
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return "", err
	}
	defer tx.Rollback()
	id := rand.Text()
	if !kb.IsScope(kind) {
		id, err = ensureSource(ctx, tx, kb.Member{Link: link, Kind: kind}, project)
		if err != nil {
			return "", err
		}
	}
	res, err := tx.ExecContext(ctx, "INSERT OR IGNORE INTO library_subscriptions(id,link,kind,project) VALUES(?,?,?,?)", id, link, kind, project)
	if err != nil {
		return "", err
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return "", errors.New("该项目已挂载此范围")
	}
	if !kb.IsScope(kind) {
		if _, err = tx.ExecContext(ctx, "INSERT INTO library_members VALUES(?,?,'')", id, id); err != nil {
			return "", err
		}
	}
	return id, tx.Commit()
}

func ensureSource(ctx context.Context, tx *sql.Tx, m kb.Member, project string) (string, error) {
	var id string
	err := tx.QueryRowContext(ctx, `INSERT INTO library_sources(id,link,kind,project) VALUES(?,?,?,?)
 ON CONFLICT(link,project) DO UPDATE SET disabled=0,kind=excluded.kind RETURNING id`, rand.Text(), m.Link, m.Kind, project).Scan(&id)
	return id, err
}

func (s *Store) Links(ctx context.Context) ([]LibrarySource, error) {
	rows, err := s.db.QueryContext(ctx, `SELECT b.id,b.link,b.kind,b.project,b.disabled,b.checked,b.due,b.skipped,b.problem,
 coalesce(s.id,''),coalesce(s.link,''),coalesce(s.kind,''),coalesce(m.title,''),coalesce(s.checked,0),
 coalesce(s.revision,''),coalesce(s.problem,''),coalesce(s.due,0),coalesce(s.files,0),coalesce(s.skipped,0),
 (SELECT count(DISTINCT item) FROM library_refs WHERE origin=s.id)
 FROM library_subscriptions b LEFT JOIN library_members m ON m.subscription=b.id
 LEFT JOIN library_sources s ON s.id=m.source ORDER BY b.rowid DESC,m.title,s.link`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []LibrarySource{}
	for rows.Next() {
		var b, d LibrarySource
		if err = rows.Scan(&b.ID, &b.Link, &b.Kind, &b.Project, &b.Disabled, &b.Checked, &b.Due, &b.Skipped, &b.Problem, &d.ID, &d.Link, &d.Kind, &d.Title, &d.Checked, &d.Revision, &d.Problem, &d.Due, &d.Files, &d.Skipped, &d.Parts); err != nil {
			return nil, err
		}
		// Retain legacy snapshots without exposing obsolete provider errors.
		if b.Kind == "codebase" || b.Kind == "codebase_repo" {
			b.Kind, b.Disabled, b.Problem, b.Due = "archived", true, "", 0
			d.Kind, d.Problem = "archived", ""
		} else if !kb.IsScope(b.Kind) {
			d.ID = b.ID
			d.Project = b.Project
			d.Disabled = b.Disabled
			out = append(out, d)
			continue
		}
		if len(out) == 0 || out[len(out)-1].ID != b.ID {
			out = append(out, b)
		}
		if d.ID == "" {
			continue
		}
		g := &out[len(out)-1]
		g.Members = append(g.Members, d)
		g.Parts += d.Parts
		g.Files += d.Files
		g.Skipped += d.Skipped
		if d.Problem != "" {
			g.Failed++
		}
		if g.Kind != "archived" && d.Due <= time.Now().UnixMilli() && g.Problem == "" {
			g.Pending++
		}
	}
	return out, rows.Err()
}

// LinkEnabled lets long directory walks stop when the local subscription
// is paused or removed, even if the CLI has more pages left to read.
func (s *Store) LinkEnabled(ctx context.Context, d LibrarySource) (bool, error) {
	query := "SELECT EXISTS(SELECT 1 FROM library_sources WHERE id=? AND disabled=0)"
	if kb.IsScope(d.Kind) {
		query = "SELECT EXISTS(SELECT 1 FROM library_subscriptions WHERE id=? AND disabled=0)"
	}
	var enabled bool
	err := s.db.QueryRowContext(ctx, query, d.ID).Scan(&enabled)
	return enabled, err
}

func (s *Store) NextLink(ctx context.Context, now time.Time) (d LibrarySource, err error) {
	err = s.db.QueryRowContext(ctx, `SELECT id,link,kind,project,due FROM (
 SELECT id,link,kind,project,due,0 priority FROM library_subscriptions
 WHERE kind='lark_dir' AND disabled=0 AND due<=?
 UNION ALL
 SELECT id,link,kind,project,due,1 FROM library_sources WHERE kind NOT IN ('codebase_repo','codebase') AND disabled=0 AND due<=?
 ) ORDER BY priority,due LIMIT 1`, now.UnixMilli(), now.UnixMilli()).Scan(&d.ID, &d.Link, &d.Kind, &d.Project, &d.Due)
	if errors.Is(err, sql.ErrNoRows) {
		err = nil
	}
	return
}

// Only prune after a complete listing. Paused subscriptions retain their
// references. Other live subscriptions can still refresh a shared article.
func reconcileSources(ctx context.Context, tx *sql.Tx) error {
	if _, err := tx.ExecContext(ctx, `DELETE FROM library_sources WHERE NOT EXISTS(SELECT 1 FROM library_members WHERE source=library_sources.id)`); err != nil {
		return err
	}
	if _, err := tx.ExecContext(ctx, `UPDATE library_sources SET disabled=NOT EXISTS(
 SELECT 1 FROM library_members m JOIN library_subscriptions b ON b.id=m.subscription
 WHERE m.source=library_sources.id AND b.disabled=0 AND b.problem='')`); err != nil {
		return err
	}
	return sweepReferences(ctx, tx)
}

func (s *Store) LinkAction(ctx context.Context, id, action string) error {
	s.wmu.Lock()
	defer s.wmu.Unlock()
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	var result sql.Result
	switch action {
	case "pause":
		result, err = tx.ExecContext(ctx, "UPDATE library_subscriptions SET disabled=1 WHERE id=?", id)
	case "sync":
		if _, err = tx.ExecContext(ctx, "UPDATE library_sources SET due=0,problem='' WHERE id=?", id); err != nil {
			return err
		}
		result, err = tx.ExecContext(ctx, "UPDATE library_subscriptions SET disabled=0,due=0,problem='' WHERE id=? AND kind NOT IN ('codebase','codebase_repo')", id)
	case "remove":
		result, err = tx.ExecContext(ctx, "DELETE FROM library_subscriptions WHERE id=?", id)
	default:
		return errors.New("未知操作")
	}
	if err != nil {
		return err
	}
	if n, _ := result.RowsAffected(); n == 0 {
		return sql.ErrNoRows
	}
	if err = reconcileSources(ctx, tx); err != nil {
		return err
	}
	return tx.Commit()
}

func (s *Store) PublishInventory(ctx context.Context, d LibrarySource, inv kb.Inventory, fetchErr error) error {
	s.wmu.Lock()
	defer s.wmu.Unlock()
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	now := time.Now()
	var result sql.Result
	if fetchErr != nil {
		result, err = tx.ExecContext(ctx, `UPDATE library_subscriptions SET checked=?,due=?,problem=? WHERE id=? AND disabled=0`, now.UnixMilli(), now.Add(time.Hour).UnixMilli(), fetchErr.Error(), d.ID)
	} else {
		result, err = tx.ExecContext(ctx, `UPDATE library_subscriptions SET checked=?,due=?,problem='',skipped=? WHERE id=? AND disabled=0`, now.UnixMilli(), now.Add(24*time.Hour).UnixMilli(), inv.Skipped, d.ID)
	}
	if err != nil {
		return err
	}
	if n, _ := result.RowsAffected(); n == 0 {
		return nil
	}
	if fetchErr == nil {
		if _, err = tx.ExecContext(ctx, "DELETE FROM library_members WHERE subscription=?", d.ID); err != nil {
			return err
		}
		for _, m := range inv.Members {
			id, err := ensureSource(ctx, tx, m, d.Project)
			if err != nil {
				return err
			}
			if _, err = tx.ExecContext(ctx, "INSERT OR IGNORE INTO library_members VALUES(?,?,?)", d.ID, id, m.Title); err != nil {
				return err
			}
		}
		if d.Due == 0 {
			if _, err = tx.ExecContext(ctx, `UPDATE library_sources SET due=0,problem='' WHERE id IN (SELECT source FROM library_members WHERE subscription=?)`, d.ID); err != nil {
				return err
			}
		}
	}
	if err = reconcileSources(ctx, tx); err != nil {
		return err
	}
	return tx.Commit()
}
