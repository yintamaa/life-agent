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

const knowledgeSchema = `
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

func (s *Store) SaveKnowledge(ctx context.Context, k Knowledge) (Knowledge, error) {
	if err := k.Normalize(); err != nil {
		return k, err
	}
	s.wmu.Lock()
	defer s.wmu.Unlock()
	old := k.Updated
	k.Updated = max(time.Now().UnixMilli(), old+1)
	if k.State != "active" && k.State != "archive" {
		return k, errors.New("请确认或归档这条知识")
	}
	if k.ID == "" {
		k.ID = rand.Text()
		if k.Source == "" {
			k.Source = "手动贡献"
		}
		_, err := s.db.ExecContext(ctx, "INSERT INTO knowledge VALUES(?,?,?,?,?,?,?,?)", k.ID, k.Title, k.Body, k.Kind, k.Project, k.Source, k.State, k.Updated)
		return k, err
	}
	res, err := s.db.ExecContext(ctx, "UPDATE knowledge SET title=?,body=?,kind=?,project=?,source=?,state=?,updated=? WHERE id=? AND updated=? AND state<>'linked'", k.Title, k.Body, k.Kind, k.Project, k.Source, k.State, k.Updated, k.ID, old)
	if err == nil {
		if n, _ := res.RowsAffected(); n != 1 {
			err = errors.New("记录已变化，请刷新后重试")
		}
	}
	return k, err
}

func (s *Store) DeleteKnowledge(ctx context.Context, id string, rev int64) error {
	res, err := s.db.ExecContext(ctx, "DELETE FROM knowledge WHERE id=? AND updated=? AND state<>'linked'", id, rev)
	if err == nil {
		if n, _ := res.RowsAffected(); n != 1 {
			return errors.New("记录已变化，请刷新后重试")
		}
	}
	return err
}

func (s *Store) Knowledge(ctx context.Context, state, q string) ([]Knowledge, error) {
	query := "SELECT * FROM knowledge WHERE state=?"
	args := []any{state}
	q = strings.TrimSpace(q)
	if utf8.RuneCountInString(q) >= 3 {
		query += " AND rowid IN (SELECT rowid FROM knowledge_fts WHERE knowledge_fts MATCH ?)"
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
		if err = rows.Scan(&k.ID, &k.Title, &k.Body, &k.Kind, &k.Project, &k.Source, &k.State, &k.Updated); err != nil {
			return nil, err
		}
		out = append(out, k)
	}
	return out, rows.Err()
}

// Recall is called only for the private assistant. A scoped record requires
// an explicit #project token in this turn, never a match in tool output.
func (s *Store) Recall(ctx context.Context, text string) string {
	plan := memory.Plan(text)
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
		if pair.IncludeBody {
			short = append(short, "instr(lower(k.title||' '||k.body),lower(?))>0")
		} else {
			short = append(short, "instr(lower(k.title),lower(?))>0")
		}
		extras = append(extras, pair.Text)
	}
	short = append(short, "0")
	query := `WITH hits AS MATERIALIZED (
	SELECT rowid AS rid,rank AS relevance,snippet(knowledge_fts,1,'','','…',60) AS passage
	FROM knowledge_fts WHERE knowledge_fts MATCH ? AND project IN (` + marks + `) ORDER BY rank LIMIT 100)
	SELECT k.title,k.body,k.kind,k.project,coalesce(h.passage,''),k.state,
 COALESCE((SELECT s.link||' '||r.file FROM library_refs r JOIN library_sources s ON s.id=r.origin WHERE r.item=k.id ORDER BY r.origin LIMIT 1),'')
	FROM knowledge k LEFT JOIN hits h ON h.rid=k.rowid
	WHERE (k.state='active' OR (k.state='linked' AND (h.rid IS NOT NULL OR ` + strings.Join(short, " OR ") + `))) AND k.project IN (` + marks + `)
	ORDER BY instr(lower(?),lower(k.title))>0 DESC, k.state='active' AND k.kind IN ('偏好','目标') DESC, h.rid IS NOT NULL DESC, k.project<>'' DESC,
	h.relevance,k.state='active' DESC,k.kind IN ('偏好','目标') DESC,k.updated DESC LIMIT 24`
	args := append([]any{"{title body} : (" + strings.Join(terms, " OR ") + ")"}, scopes...)
	args = append(args, extras...)
	args = append(args, scopes...)
	rows, err := s.db.QueryContext(ctx, query, append(args, text)...)
	if err != nil {
		return ""
	}
	defer rows.Close()
	var hits []memory.Hit
	for rows.Next() {
		var hit memory.Hit
		if rows.Scan(&hit.Title, &hit.Body, &hit.Kind, &hit.Project, &hit.Passage, &hit.State, &hit.Source) != nil {
			return ""
		}
		hits = append(hits, hit)
	}
	if rows.Err() != nil {
		return ""
	}
	return plan.Format(hits)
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

// Only explicit preference cues in private main-session user turns and
// accepted notes qualify. IM archives and raw tool transcripts stay out.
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
	rows, err := tx.QueryContext(ctx, `SELECT '偏好','用户偏好',json_extract(e.payload,'$.text'),'小刺 · '||t.id
 FROM task_events e JOIN tasks t ON t.id=e.task_id
 WHERE e.type='user' AND e.at>=? AND e.at<=? AND json_extract(NULLIF(t.team,''),'$.role')='main'
 UNION ALL SELECT '经验',n.title,t.result,'已验收 · '||t.id FROM notes n JOIN tasks t ON n.task_id=t.id
 WHERE n.outcome='accepted' AND n.closed_at>=? AND n.closed_at<=?
 UNION ALL SELECT '技能',title,'「'||title||'」过去 7 天已验收 '||count(*)||' 次同名任务。建议提炼可复用步骤、输入与验收标准。','重复便签 · '||max(task_id) FROM notes
 WHERE outcome='accepted' AND closed_at>=? GROUP BY title HAVING count(*)>=3 AND max(closed_at)>=?`, since, r.At, since, r.At, now.AddDate(0, 0, -7).UnixMilli(), since)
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
		res, e = tx.ExecContext(ctx, `INSERT INTO knowledge SELECT ?,?,?,?,'',?,'pending',? WHERE NOT EXISTS(SELECT 1 FROM knowledge WHERE body=?)`, rand.Text(), k.Title, k.Body, k.Kind, k.Source, at, k.Body)
		if e != nil {
			return 0, e
		}
		n, _ := res.RowsAffected()
		added += int(n)
	}

	return added, nil
}
