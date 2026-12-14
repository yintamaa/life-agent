package store

import (
	"context"
	"crypto/rand"
	"database/sql"
	"errors"
	"fmt"
	"sort"
	"strings"
	"time"
	"unicode/utf8"

	kb "github.com/yintamaa/life-agent/internal/knowledge"
)

const librarySchema = `
CREATE TABLE IF NOT EXISTS library_sources (
 id TEXT PRIMARY KEY,link TEXT NOT NULL,kind TEXT NOT NULL,project TEXT NOT NULL,
 checked INTEGER DEFAULT 0,stamp TEXT DEFAULT '',revision TEXT DEFAULT '',problem TEXT DEFAULT '',
 disabled INTEGER DEFAULT 0,due INTEGER DEFAULT 0,files INTEGER DEFAULT 0,skipped INTEGER DEFAULT 0,
 UNIQUE(link,project));
CREATE TABLE IF NOT EXISTS library_refs (
 origin TEXT NOT NULL REFERENCES library_sources(id) ON DELETE CASCADE,
 item TEXT NOT NULL REFERENCES knowledge(id) ON DELETE CASCADE, file TEXT NOT NULL, title TEXT NOT NULL,
 PRIMARY KEY(origin,item,file,title));
CREATE INDEX IF NOT EXISTS ref_item ON library_refs(item);
CREATE TABLE IF NOT EXISTS library_reports(
 id TEXT PRIMARY KEY, project TEXT NOT NULL,topic TEXT NOT NULL,task TEXT NOT NULL UNIQUE,
 state TEXT NOT NULL,created INTEGER NOT NULL,result TEXT DEFAULT '');
`

type LibrarySource struct {
	ID       string `json:"id"`
	Link     string `json:"link"`
	Kind     string `json:"kind"`
	Project  string `json:"project"`
	Checked  int64  `json:"checked"`
	Revision string `json:"revision"`
	Problem  string `json:"problem"`
	Disabled bool   `json:"disabled"`
	Due      int64  `json:"due"`
	Files    int    `json:"files"`
	Skipped  int    `json:"skipped"`
	Parts    int    `json:"parts"`
}

func (s *Store) AddLink(ctx context.Context, d LibrarySource) (string, error) {
	link, kind, err := kb.Normalize(d.Link, d.Kind)
	if err != nil {
		return "", err
	}
	scope := strings.TrimSpace(d.Project)
	if utf8.RuneCountInString(scope) > 60 || strings.ContainsAny(scope, " \n\r\t#\x00") {
		return "", errors.New("项目名不能含空格或 #，最多 60 字")
	}
	id := rand.Text()
	res, err := s.db.ExecContext(ctx, "INSERT OR IGNORE INTO library_sources(id,link,kind,project) VALUES(?,?,?,?)", id, link, kind, scope)
	if err != nil {
		return "", err
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return "", errors.New("该项目已挂载此链接")
	}
	return id, nil
}
func (s *Store) Links(ctx context.Context) ([]LibrarySource, error) {
	rows, err := s.db.QueryContext(ctx, `SELECT id,link,kind,project,checked,revision,problem,disabled,due,files,skipped,
 (SELECT count(DISTINCT item) FROM library_refs WHERE origin=id) FROM library_sources ORDER BY rowid DESC`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []LibrarySource{}
	for rows.Next() {
		var d LibrarySource
		if err = rows.Scan(&d.ID, &d.Link, &d.Kind, &d.Project, &d.Checked, &d.Revision, &d.Problem, &d.Disabled, &d.Due, &d.Files, &d.Skipped, &d.Parts); err != nil {
			return nil, err
		}
		out = append(out, d)
	}
	return out, rows.Err()
}

// NextLink keeps the worker's idle check independent of the number of indexed articles.
func (s *Store) NextLink(ctx context.Context, now time.Time) (d LibrarySource, err error) {
	err = s.db.QueryRowContext(ctx, "SELECT id,link,kind,project FROM library_sources WHERE disabled=0 AND due<=? ORDER BY due,rowid LIMIT 1", now.UnixMilli()).Scan(&d.ID, &d.Link, &d.Kind, &d.Project)
	if errors.Is(err, sql.ErrNoRows) {
		err = nil
	}
	return
}

func clearReferences(ctx context.Context, tx *sql.Tx, id string) error {
	_, err := tx.ExecContext(ctx, "DELETE FROM library_refs WHERE origin=?", id)
	return err
}
func sweepReferences(ctx context.Context, tx *sql.Tx) error {
	_, err := tx.ExecContext(ctx, "DELETE FROM knowledge WHERE state='linked' AND NOT EXISTS(SELECT 1 FROM library_refs WHERE item=knowledge.id)")
	if err != nil {
		return err
	}
	// A shared article may now have a different primary source.
	_, err = tx.ExecContext(ctx, "UPDATE knowledge SET title=(SELECT title FROM library_refs WHERE item=knowledge.id ORDER BY origin,file,title LIMIT 1) WHERE state='linked' AND NOT EXISTS(SELECT 1 FROM library_refs WHERE item=knowledge.id AND title=knowledge.title)")
	return err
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
		result, err = tx.ExecContext(ctx, "UPDATE library_sources SET disabled=1 WHERE id=?", id)
	case "sync":
		result, err = tx.ExecContext(ctx, "UPDATE library_sources SET disabled=0,due=0,problem='' WHERE id=?", id)
	case "remove":
		result, err = tx.ExecContext(ctx, "DELETE FROM library_sources WHERE id=?", id)
		if err == nil {
			err = sweepReferences(ctx, tx)
		}
	default:
		return errors.New("未知操作")
	}
	if err != nil {
		return err
	}
	if n, _ := result.RowsAffected(); n == 0 {
		return sql.ErrNoRows
	}
	return tx.Commit()
}

// The manifest and its contents change together. A failed refresh or a stale
// fetch after a pause/removal must never discard the last good snapshot.
func (s *Store) PublishLink(ctx context.Context, d LibrarySource, snap kb.Snapshot, fetchErr error) error {
	now := time.Now()
	var parts []kb.Part
	if fetchErr == nil {
		parts, fetchErr = kb.Split(snap)
	}
	if fetchErr != nil {
		_, err := s.db.ExecContext(ctx, `UPDATE library_sources SET checked=?,due=?,problem=? WHERE id=? AND disabled=0`, now.UnixMilli(), now.Add(time.Hour).UnixMilli(), fetchErr.Error(), d.ID)
		return err
	}
	var manifest strings.Builder
	for _, p := range parts {
		fmt.Fprintf(&manifest, "%s\x00%s\x00%s\n", p.File, p.Title, kb.Hash(p.Text))
	}
	stamp := kb.Hash(manifest.String())
	s.wmu.Lock()
	defer s.wmu.Unlock()
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	var old string
	err = tx.QueryRowContext(ctx, "SELECT stamp FROM library_sources WHERE id=? AND disabled=0", d.ID).Scan(&old)
	if errors.Is(err, sql.ErrNoRows) {
		return nil
	}
	if err != nil {
		return err
	}
	if old != stamp {
		if err = clearReferences(ctx, tx, d.ID); err != nil {
			return err
		}
		for _, p := range parts {
			id := "ref-" + kb.Hash(d.Project+"\x00"+kb.Key(p.Text))
			if _, err = tx.ExecContext(ctx, `INSERT OR IGNORE INTO knowledge VALUES(?,?,?,?,?,?,'linked',?)`, id, p.Title, p.Text, p.Topic, d.Project, "外部资料", now.UnixMilli()); err != nil {
				return err
			}
			if _, err = tx.ExecContext(ctx, "INSERT OR IGNORE INTO library_refs VALUES(?,?,?,?)", d.ID, id, p.File, p.Title); err != nil {
				return err
			}
		}
		if err = sweepReferences(ctx, tx); err != nil {
			return err
		}
	}
	revision := snap.Version
	if revision == "" || revision == "0" {
		revision = stamp[:12]
	}
	_, err = tx.ExecContext(ctx, `UPDATE library_sources SET checked=?,stamp=?,revision=?,problem='',due=?,files=?,skipped=? WHERE id=?`, now.UnixMilli(), stamp, revision, now.Add(24*time.Hour).UnixMilli(), len(snap.Documents), snap.Skipped, d.ID)
	if err != nil {
		return err
	}
	return tx.Commit()
}

type Citation struct {
	Link  string `json:"link"`
	File  string `json:"file"`
	Title string `json:"title"`
}
type Article struct {
	Knowledge
	Sources  []Citation `json:"sources"`
	Conflict bool       `json:"conflict"`
}
type Collection struct {
	Project    string          `json:"project"`
	Topic      string          `json:"topic"`
	Count      int             `json:"count"`
	Duplicates int             `json:"duplicates"`
	Conflicts  int             `json:"conflicts"`
	Reports    []LibraryReport `json:"reports,omitempty"`
	Items      []Article       `json:"items,omitempty"`
}

func (s *Store) Collections(ctx context.Context) ([]Collection, error) {
	rows, err := s.db.QueryContext(ctx, `SELECT k.*,coalesce(s.link,''),coalesce(r.file,''),coalesce(r.title,'')
 FROM knowledge k LEFT JOIN library_refs r ON r.item=k.id LEFT JOIN library_sources s ON s.id=r.origin
 WHERE k.state IN ('active','linked') ORDER BY k.state,k.project,k.title,k.id,r.origin,r.file,r.title`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []Collection{}
	type position struct{ group, item int }
	groups := map[string]int{}
	seen := map[string]position{}
	titles := map[string]position{}
	for rows.Next() {
		var k Article
		var ref Citation
		if err = rows.Scan(&k.ID, &k.Title, &k.Body, &k.Kind, &k.Project, &k.Source, &k.State, &k.Updated, &ref.Link, &ref.File, &ref.Title); err != nil {
			return nil, err
		}
		if ref.Link == "" {
			ref.Title = k.Source
		}
		key := k.Project + "\x00" + kb.Key(k.Body)
		if pos, ok := seen[key]; ok {
			g := &out[pos.group]
			item := &g.Items[pos.item]
			item.Sources = append(item.Sources, ref)
			g.Duplicates++
			continue
		}
		if k.State == "linked" {
			k.Kind = ""
		}
		topic := kb.Topic(k.Kind, k.Title, k.Body)
		if k.State == "linked" {
			k.Kind = topic
		}
		groupKey := k.Project + "\x00" + topic
		n, ok := groups[groupKey]
		if !ok {
			n = len(out)
			groups[groupKey] = n
			out = append(out, Collection{Project: k.Project, Topic: topic})
		}
		g := &out[n]
		pos := position{n, len(g.Items)}
		titleKey := k.Project + "\x00" + strings.ToLower(strings.TrimSpace(k.Title))
		if other, ok := titles[titleKey]; ok {
			prev := &out[other.group].Items[other.item]
			if !prev.Conflict {
				prev.Conflict = true
				out[other.group].Conflicts++
			}
			k.Conflict = true
			g.Conflicts++
		}
		titles[titleKey] = pos
		seen[key] = pos
		k.Sources = []Citation{ref}
		g.Items = append(g.Items, k)
		g.Count++
	}
	sort.Slice(out, func(i, j int) bool {
		if out[i].Project != out[j].Project {
			return out[i].Project < out[j].Project
		}
		return out[i].Topic < out[j].Topic
	})
	return out, rows.Err()
}
