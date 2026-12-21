package store

import (
	"context"
	"time"

	"github.com/yintamaa/life-agent/internal/triage"
)

// Keep the existing needs_attention flag for old clients. Only open or unread
// conversations have a tier on upgrade. Old rows lack bot/mute metadata, so
// don't submit them to a model until a new eligible message arrives.
func (s *Store) migrateTriage() error {
	tx, err := s.db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	var exists bool
	if err := tx.QueryRow(`SELECT EXISTS(SELECT 1 FROM pragma_table_info('conversations') WHERE name='triage_tier')`).Scan(&exists); err != nil {
		return err
	}
	if exists {
		return nil
	}
	_, err = tx.Exec(`
ALTER TABLE conversations ADD COLUMN triage_tier TEXT NOT NULL DEFAULT '';
ALTER TABLE conversations ADD COLUMN triage_mode TEXT NOT NULL DEFAULT '';
ALTER TABLE conversations ADD COLUMN triage_reason TEXT NOT NULL DEFAULT '';
ALTER TABLE conversations ADD COLUMN triage_start INTEGER NOT NULL DEFAULT 0;
ALTER TABLE conversations ADD COLUMN triage_due INTEGER NOT NULL DEFAULT 0;
CREATE INDEX triage_pending ON conversations(source,triage_due) WHERE triage_due>0;
UPDATE conversations SET triage_tier=CASE WHEN needs_attention=1 THEN 'action' ELSE 'fyi' END,
 triage_mode='rule',triage_start=last_message_at,triage_reason='沿用原有会话状态'
 WHERE needs_attention=1 OR unread>0;`)
	if err != nil {
		return err
	}
	return tx.Commit()
}

type TriageItem struct {
	messageIDs []string
	ID         string
	Count      int64
	Mode       string
	Input      triage.Input
	Incomplete bool
}

// Only send bounded, pseudonymous text to the classifier. No contact names,
// chat identifiers, attachments or conversation titles are needed.
func (s *Store) TriageBatch(ctx context.Context, source string, now time.Time) ([]TriageItem, error) {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()
	cutoff := ms(now.Add(-24 * time.Hour))
	rows, err := tx.QueryContext(ctx, `SELECT id, msg_count, triage_mode, kind, triage_tier, triage_start
FROM inbox_conversations WHERE source=? AND triage_due>0 AND triage_due<=? AND last_message_at>=?
 AND triage_mode IN ('rule','retry') AND NOT `+isAlert+` ORDER BY needs_attention DESC,triage_due,id LIMIT 8`, source, ms(now), cutoff)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var items []TriageItem
	for rows.Next() {
		var t TriageItem
		var start int64
		if err := rows.Scan(&t.ID, &t.Count, &t.Mode, &t.Input.Kind, &t.Input.Tier, &start); err != nil {
			return nil, err
		}
		t.Incomplete = start < cutoff
		t.Input.Index = len(items) + 1
		items = append(items, t)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	for i := range items {
		t := &items[i]
		history, err := tx.QueryContext(ctx, `SELECT m.id,is_self,mentions_me,type,substr(text,1,400),length(text)>400,sent_at>=triage_start
FROM messages m JOIN conversations c ON c.id=m.conversation_id
WHERE c.id=? AND m.source=? AND sent_at>=? ORDER BY sent_at DESC, m.rowid DESC LIMIT 9`, t.ID, source, cutoff)
		if err != nil {
			return nil, err
		}
		for history.Next() {
			var m triage.Line
			var clipped bool
			var messageID string
			if err := history.Scan(&messageID, &m.Me, &m.Mention, &m.Type, &m.Text, &clipped, &m.Current); err != nil {
				history.Close()
				return nil, err
			}
			if m.Current && (len(t.Input.Lines) == 8 || clipped) {
				t.Incomplete = true
			}
			if len(t.Input.Lines) < 8 {
				t.messageIDs = append(t.messageIDs, messageID)
				t.Input.Lines = append(t.Input.Lines, m)
			}
		}
		history.Close()
		if err := history.Err(); err != nil {
			return nil, err
		}
	}
	return items, nil
}

// A read receipt changes change_seq but must not close a request. msg_count
// rejects even same-timestamp arrivals, and a cleared mode rejects done.
func (s *Store) FinishTriage(ctx context.Context, source string, batch []TriageItem, results map[int]triage.Result, now time.Time) error {
	s.wmu.Lock()
	defer s.wmu.Unlock()
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	changed := false
	for _, t := range batch {
		res, ok := results[t.Input.Index]
		mode, due := "ai", int64(0)
		if !ok || !res.Valid() {
			res.Tier = t.Input.Tier
			mode, res.Reason = "failed", "模型不可用，保留规则分类"
			if t.Mode != "retry" {
				mode, due, res.Reason = "retry", ms(now.Add(10*time.Minute)), "暂按规则分类，稍后重试"
			}
		} else if t.Incomplete && t.Input.Tier == "action" && res.Tier != "action" {
			mode, res.Tier, res.Reason = "rule", "action", "上下文不完整，保留待处理请求"
		}
		r, err := tx.ExecContext(ctx, `UPDATE conversations SET needs_attention=?,triage_tier=?,triage_reason=?,triage_mode=?,triage_due=?,change_seq=?
 WHERE id=? AND source=? AND msg_count=? AND triage_mode=? AND triage_due>0 AND NOT `+isAlert,
			b2i(res.Tier == "action"), res.Tier, res.Reason, mode, due, s.nextSeq(), t.ID, source, t.Count, t.Mode)
		if err != nil {
			return err
		}
		n, _ := r.RowsAffected()
		if n > 0 && source == prioritySource && mode == "ai" && res.Tier == "action" {
			for _, action := range res.Actions {
				index := action.Line - 1
				if index < 0 || index >= len(t.messageIDs) || !t.Input.Lines[index].Current || action.Quote == "" {
					continue
				}
				if err := trackPriority(ctx, tx, t.messageIDs[index], action, now, !t.Incomplete); err != nil {
					return err
				}
			}
		}
		changed = changed || n > 0
	}
	if err := tx.Commit(); err != nil {
		return err
	}
	if changed {
		s.changed(source)
	}
	return nil
}
