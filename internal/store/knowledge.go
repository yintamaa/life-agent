package store

import (
	"context"
	"crypto/rand"
	"database/sql"
	"errors"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/yintamaa/life-agent/pkg/memory"
)

const knowledgeSchema = learningSchema + `
CREATE TABLE IF NOT EXISTS knowledge(
 id TEXT PRIMARY KEY, title TEXT NOT NULL, body TEXT NOT NULL, kind TEXT NOT NULL,
 project TEXT NOT NULL, source TEXT NOT NULL, state TEXT NOT NULL, updated INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS knowledge_state ON knowledge(state,updated DESC);
CREATE VIRTUAL TABLE IF NOT EXISTS knowledge_fts USING fts5(title,body,project,content='knowledge',content_rowid='rowid',tokenize='trigram');
CREATE TRIGGER IF NOT EXISTS knowledge_ai AFTER INSERT ON knowledge BEGIN
 INSERT INTO knowledge_fts(rowid,title,body,project) VALUES(new.rowid,new.title,new.body,new.project);
END;
CREATE TRIGGER IF NOT EXISTS knowledge_ad AFTER DELETE ON knowledge BEGIN
 INSERT INTO knowledge_fts(knowledge_fts,rowid,title,body,project) VALUES('delete',old.rowid,old.title,old.body,old.project);
END;
CREATE TRIGGER IF NOT EXISTS knowledge_au AFTER UPDATE ON knowledge BEGIN
 INSERT INTO knowledge_fts(knowledge_fts,rowid,title,body,project) VALUES('delete',old.rowid,old.title,old.body,old.project);
 INSERT INTO knowledge_fts(rowid,title,body,project) VALUES(new.rowid,new.title,new.body,new.project);
END;
CREATE TABLE IF NOT EXISTS memory_reviews(day TEXT PRIMARY KEY, at INTEGER NOT NULL, added INTEGER NOT NULL, pending INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS memory_digests(
 id TEXT PRIMARY KEY, created INTEGER NOT NULL, state TEXT NOT NULL, added INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS memory_seen(fingerprint TEXT PRIMARY KEY);
`

type Knowledge = memory.Knowledge

// Millisecond timestamps are also the revision numbers. An edit of an older
// item must sort after a new item saved in the same millisecond. The caller
// holds wmu. The knowledge_state index covers this lookup.
func activeRevision(ctx context.Context, db recordReader, previous int64) (int64, error) {
	var latest int64
	err := db.QueryRowContext(ctx, "SELECT coalesce(max(updated),0) FROM knowledge WHERE state='active'").Scan(&latest)
	return max(time.Now().UnixMilli(), previous+1, latest+1), err
}

func (s *Store) SaveKnowledge(ctx context.Context, k Knowledge) (Knowledge, error) {
	// Scope and provenance are server-owned even if supplied on a POST.
	k.Automatic, k.Shared, k.Replaces, k.Task = false, false, false, ""
	if err := k.Normalize(); err != nil {
		return k, err
	}
	s.wmu.Lock()
	defer s.wmu.Unlock()
	old := k.Updated
	if k.ID == "" {
		old = 0
	}
	if k.State != "active" && k.State != "archive" {
		return k, errors.New("请确认或归档这条知识")
	}
	k.Updated = max(time.Now().UnixMilli(), old+1)
	if k.State == "active" && k.Kind == "偏好" {
		next, err := activeRevision(ctx, s.db, old)
		if err != nil {
			return k, err
		}
		k.Updated = next
	}
	if k.ID == "" {
		k.ID = rand.Text()
		if k.Source == "" {
			k.Source = "手动贡献"
		}
		_, err := s.db.ExecContext(ctx, "INSERT INTO knowledge VALUES(?,?,?,?,?,?,?,?)", k.ID, k.Title, k.Body, k.Kind, k.Project, k.Source, k.State, k.Updated)
		return k, err
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return k, err
	}
	defer tx.Rollback()
	if err = saveEditedMemory(ctx, tx, k, old); err != nil {
		return k, err
	}
	err = tx.QueryRowContext(ctx, `SELECT automatic,binding<>'',previous<>'',task FROM memory_rules WHERE item=?`, k.ID).
		Scan(&k.Automatic, &k.Shared, &k.Replaces, &k.Task)
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return k, err
	}
	return k, tx.Commit()
}

func (s *Store) DeleteKnowledge(ctx context.Context, id string, rev int64) error {
	s.wmu.Lock()
	defer s.wmu.Unlock()
	res, err := s.db.ExecContext(ctx, "DELETE FROM knowledge WHERE id=? AND updated=? AND state<>'linked'", id, rev)
	if err == nil {
		if n, _ := res.RowsAffected(); n != 1 {
			return errors.New("记录已变化，请刷新后重试")
		}
	}
	return err
}

func (s *Store) Knowledge(ctx context.Context, state, q string) ([]Knowledge, error) {
	return s.ListKnowledge(ctx, KnowledgeFilter{State: state, Query: q})
}

type KnowledgeFilter struct {
	State, Query, ID    string
	PersonalPreferences bool
}

const personalPreferences = "project='' AND kind='偏好'"

func (s *Store) PersonalPreferenceCount(ctx context.Context) (int, error) {
	var count int
	err := s.db.QueryRowContext(ctx, "SELECT count(*) FROM knowledge WHERE state='active' AND "+personalPreferences).Scan(&count)
	return count, err
}

// Filter before the page limit so even older references can be opened.
func (s *Store) ListKnowledge(ctx context.Context, filter KnowledgeFilter) ([]Knowledge, error) {
	query := `SELECT k.*,coalesce(r.automatic,0),coalesce(r.binding,'')<>'',coalesce(r.previous,'')<>'',coalesce(r.task,'')
 FROM knowledge k LEFT JOIN memory_rules r ON r.item=k.id WHERE k.state=?`
	args := []any{filter.State}
	if filter.PersonalPreferences {
		query += " AND " + personalPreferences
	}
	if filter.ID != "" {
		query += " AND k.id=?"
		args = append(args, filter.ID)
	}
	q := strings.TrimSpace(filter.Query)
	if utf8.RuneCountInString(q) >= 3 {
		query += " AND k.rowid IN (SELECT rowid FROM knowledge_fts WHERE knowledge_fts MATCH ?)"
		args = append(args, `"`+strings.ReplaceAll(q, `"`, `""`)+`"`)
	} else if q != "" {
		query += " AND instr(lower(title||body||project),lower(?))>0"
		args = append(args, q)
	}
	rows, err := s.db.QueryContext(ctx, query+" ORDER BY updated DESC,id LIMIT 150", args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []Knowledge{}
	for rows.Next() {
		var k Knowledge
		if err = rows.Scan(&k.ID, &k.Title, &k.Body, &k.Kind, &k.Project, &k.Source, &k.State, &k.Updated, &k.Automatic, &k.Shared, &k.Replaces, &k.Task); err != nil {
			return nil, err
		}
		out = append(out, k)
	}
	return out, rows.Err()
}

// Recall is for private, tag-based lookups without a trusted workspace.
func (s *Store) Recall(ctx context.Context, text string) string {
	result, _ := s.MemoryContext(ctx, text, memory.Plan(text), 9600)
	return result.Text
}

// Filter by audience before ranking, including inside the FTS candidate limit.
// An unrelated preference must never displace the only matching evidence.
func (s *Store) MemoryContext(ctx context.Context, text string, plan memory.Query, budget int) (memory.Context, error) {
	var empty memory.Context
	if len(plan.Projects) == 0 || (plan.Worker && plan.Binding == "") {
		return empty, nil
	}
	scopes := make([]any, len(plan.Projects))
	for index, project := range plan.Projects {
		scopes[index] = project
	}
	marks := "?" + strings.Repeat(",?", len(scopes)-1)
	var terms, short []string
	var extras []any
	for _, term := range plan.Trigrams {
		terms = append(terms, `"`+term+`"`)
	}
	if len(terms) == 0 {
		terms = []string{`"___no_term___"`}
	}
	for _, pair := range plan.Pairs {
		if pair.IncludeBody || plan.Worker {
			short = append(short, "instr(lower(k.title||' '||k.body),lower(?))>0")
		} else {
			short = append(short, "instr(lower(k.title),lower(?))>0")
		}
		extras = append(extras, pair.Text)
	}
	short = append(short, "0")
	filter := `k.project IN (` + marks + `) AND k.state IN ('active','linked') AND (coalesce(r.binding,'')='' OR r.binding=?)`
	if plan.ImplicitWorkspace {
		filter = `k.project IN (` + marks + `) AND ((k.project='' AND k.state IN ('active','linked') AND coalesce(r.binding,'')='') OR (k.state='active' AND r.binding=?))`
	}
	if plan.Worker {
		filter = `k.project IN (` + marks + `) AND k.state='active' AND r.binding=?`
	}
	scopes = append(scopes, plan.Binding)
	query := `WITH hits AS MATERIALIZED (
	SELECT knowledge_fts.rowid AS rid,rank AS relevance,snippet(knowledge_fts,1,'','','…',60) AS passage
	FROM knowledge_fts JOIN knowledge k ON k.rowid=knowledge_fts.rowid LEFT JOIN memory_rules r ON r.item=k.id
	WHERE knowledge_fts MATCH ? AND ` + filter + ` ORDER BY rank LIMIT 100),
	candidates AS (
	SELECT k.*,k.rowid AS sequence,coalesce(h.passage,'') AS passage, h.relevance AS rank,
	coalesce(r.binding,'') AS binding,coalesce(r.slot,'') AS slot,coalesce(r.automatic,0) AS automatic,
	instr(lower(?),lower(k.title))>0 AS exact,
	(h.rid IS NOT NULL OR ` + strings.Join(short, " OR ") + `) AS matched
	FROM knowledge k LEFT JOIN hits h ON h.rid=k.rowid LEFT JOIN memory_rules r ON r.item=k.id
	WHERE ` + filter + `)
	SELECT id,updated,title,body,kind,project,passage,state,binding,slot,automatic,exact OR matched,sequence,
	CASE WHEN state='linked' THEN coalesce((SELECT s.link||' '||l.file FROM library_refs l JOIN library_sources s ON s.id=l.origin WHERE l.item=c.id ORDER BY l.origin LIMIT 1),'') ELSE source END
	FROM candidates c WHERE exact OR matched OR (state='active' AND (kind IN ('偏好','目标') OR project<>''))
	ORDER BY exact DESC,matched DESC,rank IS NOT NULL DESC,project<>'' DESC,rank,state='active' DESC,
	kind IN ('偏好','目标') DESC,updated DESC,id LIMIT 24`
	args := append([]any{"{title body} : (" + strings.Join(terms, " OR ") + ")"}, scopes...)
	args = append(args, text)
	args = append(args, extras...)
	args = append(args, scopes...)
	rows, err := s.db.QueryContext(ctx, query, args...)
	if err != nil {
		return empty, err
	}
	defer rows.Close()
	var hits []memory.Hit
	for rows.Next() {
		var h memory.Hit
		if err = rows.Scan(&h.ID, &h.Updated, &h.Title, &h.Body, &h.Kind, &h.Project, &h.Passage, &h.State, &h.Binding, &h.Slot, &h.Automatic, &h.Relevant, &h.Sequence, &h.Source); err != nil {
			return empty, err
		}
		h.InPrompt = h.Automatic && h.Body == strings.TrimSpace(text)
		hits = append(hits, h)
	}
	if err = rows.Err(); err != nil {
		return empty, err
	}
	return plan.Context(hits, budget), nil
}

type Review struct {
	Day     string `json:"day"`
	At      int64  `json:"at"`
	Added   int    `json:"added"`
	Pending int    `json:"pending"`
}

func (s *Store) LastReview(ctx context.Context) (r Review, err error) {
	err = s.db.QueryRowContext(ctx, "SELECT * FROM memory_reviews ORDER BY at DESC LIMIT 1").Scan(&r.Day, &r.At, &r.Added, &r.Pending)
	if errors.Is(err, sql.ErrNoRows) {
		err = nil
	}
	return
}

// Direct turns and verified lessons are handled when they happen. Never mine
// old user events, tool output or entire task results as pending memories.
// A repeated pattern may still merit an optional skill suggestion.
func (s *Store) ReviewMemory(ctx context.Context, now time.Time) (Review, error) {
	s.wmu.Lock()
	defer s.wmu.Unlock()
	r := Review{Day: now.Format("2006-01-02"), At: now.UnixMilli()}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return r, err
	}
	defer tx.Rollback()
	var since int64
	if err = tx.QueryRowContext(ctx, "SELECT coalesce(max(at),?) FROM memory_reviews", now.AddDate(0, 0, -7).UnixMilli()).Scan(&since); err != nil {
		return r, err
	}
	on, resumed, err := learningWindow(ctx, tx)
	if err != nil {
		return r, err
	}
	rows, err := tx.QueryContext(ctx, `SELECT '技能',title,'「'||title||'」过去 7 天已验收 '||count(*)||' 次同名任务。建议提炼可复用步骤、输入与验收标准。','重复便签 · '||max(task_id)
 FROM notes WHERE ? AND outcome='accepted' AND closed_at>? AND closed_at<=? AND instr(title,'#')=0
 GROUP BY title HAVING count(*)>=3 AND max(closed_at)>?`, on, max(resumed, now.AddDate(0, 0, -7).UnixMilli()), r.At, since)
	if err != nil {
		return r, err
	}
	var ideas []Knowledge
	for rows.Next() {
		var k Knowledge
		if err = rows.Scan(&k.Kind, &k.Title, &k.Body, &k.Source); err != nil {
			rows.Close()
			return r, err
		}
		if candidate, ok := k.ReviewCandidate(); ok {
			ideas = append(ideas, candidate)
		}
	}
	rows.Close()
	if err = rows.Err(); err != nil {
		return r, err
	}
	r.Added, err = queueKnowledge(ctx, tx, ideas, r.At)
	if err != nil {
		return r, err
	}
	if err = tx.QueryRowContext(ctx, "SELECT count(*) FROM notes WHERE state!='closed'").Scan(&r.Pending); err != nil {
		return r, err
	}
	_, err = tx.ExecContext(ctx, "INSERT INTO memory_reviews VALUES(?,?,?,?) ON CONFLICT(day) DO UPDATE SET at=excluded.at,added=added+excluded.added,pending=excluded.pending", r.Day, r.At, r.Added, r.Pending)
	if err != nil {
		return r, err
	}
	err = tx.Commit()
	if err == nil {
		s.changed("knowledge")
	}
	return r, err
}

func queueKnowledge(ctx context.Context, tx *sql.Tx, ideas []Knowledge, at int64) (int, error) {
	added := 0
	for _, k := range ideas {
		res, e := tx.ExecContext(ctx, "INSERT OR IGNORE INTO memory_seen VALUES(?)", k.Fingerprint())
		if e != nil {
			return 0, e
		}
		if n, _ := res.RowsAffected(); n == 0 {
			continue
		}
		res, e = tx.ExecContext(ctx, `INSERT INTO knowledge SELECT ?,?,?,?,?,?,'pending',? WHERE NOT EXISTS(SELECT 1 FROM knowledge WHERE body=? AND project=?)`, rand.Text(), k.Title, k.Body, k.Kind, k.Project, k.Source, at, k.Body, k.Project)
		if e != nil {
			return 0, e
		}
		n, _ := res.RowsAffected()
		added += int(n)
	}

	return added, nil
}
