package store

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"strings"
	"time"
)

type Digest struct {
	ID    string `json:"id"`
	State string `json:"state"`
	Added int    `json:"added"`
	At    int64  `json:"at"`
}

func (s *Store) LastDigest(ctx context.Context) (d Digest, err error) {
	err = s.db.QueryRowContext(ctx, "SELECT id,created,state,added FROM memory_digests ORDER BY created DESC LIMIT 1").Scan(&d.ID, &d.At, &d.State, &d.Added)
	if errors.Is(err, sql.ErrNoRows) {
		err = nil
	}
	return
}

// Digest only private main turns and accepted work. Record the reservation
// before dispatch so restarting the hub never starts the same review again.
func (s *Store) ReserveDigest(ctx context.Context, id string, now time.Time) (string, error) {
	s.wmu.Lock()
	defer s.wmu.Unlock()
	last, err := s.LastDigest(ctx)
	if err != nil {
		return "", err
	}
	if last.State == "running" {
		return "", errors.New("已有复盘任务正在执行")
	}
	since := now.AddDate(0, 0, -7).UnixMilli()
	if last.State == "done" {
		since = max(since, last.At)
	}
	rows, err := s.db.QueryContext(ctx, `SELECT * FROM (
 SELECT e.at,e.type,t.id,substr(json_extract(e.payload,'$.text'),1,900) FROM task_events e JOIN tasks t ON t.id=e.task_id
 WHERE e.type IN ('user','result') AND e.at>? AND e.at<=? AND json_extract(NULLIF(t.team,''),'$.role')='main'
 UNION ALL SELECT n.closed_at,'accepted',t.id,substr(n.title||' '||t.result,1,900) FROM notes n JOIN tasks t ON t.id=n.task_id
 WHERE n.outcome='accepted' AND n.closed_at>? AND n.closed_at<=?) ORDER BY 1 DESC LIMIT 60`, since, now.UnixMilli(), since, now.UnixMilli())
	if err != nil {
		return "", err
	}
	defer rows.Close()
	var lines []string
	size := 0
	for rows.Next() {
		var at int64
		var kind, task string
		var text sql.NullString
		if err = rows.Scan(&at, &kind, &task, &text); err != nil {
			return "", err
		}
		if !text.Valid || text.String == "" {
			continue
		}
		line, _ := json.Marshal([]string{kind, task, text.String})
		size += len(line)
		if size > 24000 {
			break
		}
		lines = append(lines, string(line))
	}
	if err = rows.Err(); err != nil {
		return "", err
	}
	rows.Close()
	if len(lines) == 0 {
		return "", errors.New("近期没有新对话或验收结果可供复盘")
	}
	_, err = s.db.ExecContext(ctx, "INSERT INTO memory_digests(id,created,state) VALUES(?,?,'running')", id, now.UnixMilli())
	return strings.Join(lines, "\n"), err
}

func (s *Store) FinishDigest(ctx context.Context, id, result string, ok bool) error {
	s.wmu.Lock()
	defer s.wmu.Unlock()
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	state := "failed"
	var added int
	if ok {
		state = "invalid"
		var ideas []Knowledge
		raw := strings.TrimSpace(result)
		raw = strings.TrimPrefix(raw, "```json")
		raw = strings.TrimSpace(strings.Trim(strings.TrimSpace(raw), "`"))
		if len(raw) <= 64000 && strings.HasPrefix(raw, "[") && json.Unmarshal([]byte(raw), &ideas) == nil && len(ideas) <= 8 {
			for i := range ideas {
				k := &ideas[i]
				k.Source = "模型复盘 · " + id
				k.Project = ""
				if k.Normalize() != nil {
					ideas = nil
					break
				}
			}
			if ideas != nil {
				added, err = queueKnowledge(ctx, tx, ideas, time.Now().UnixMilli())
				if err != nil {
					return err
				}
				state = "done"
			}
		}
	}
	res, err := tx.ExecContext(ctx, "UPDATE memory_digests SET state=?,added=? WHERE id=? AND state='running'", state, added, id)
	if err != nil {
		return err
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return nil
	}
	if err = tx.Commit(); err == nil {
		s.changed("knowledge")
	}
	return err
}
