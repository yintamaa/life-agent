package store

import (
	"context"
	"database/sql"
	"errors"
	"sort"
	"time"

	"github.com/yintamaa/life-agent/pkg/priority"
)

const prioritySource = "extension:larkx:larkx"

const prioritySchema = `
CREATE TABLE IF NOT EXISTS priority_items (
 id TEXT PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE,
 evidence TEXT NOT NULL UNIQUE REFERENCES messages(id) ON DELETE CASCADE,
 conversation TEXT NOT NULL, subject_key TEXT NOT NULL, title TEXT NOT NULL,
 reason TEXT NOT NULL, due INTEGER NOT NULL, urgent INTEGER NOT NULL,
 state TEXT NOT NULL DEFAULT 'open', wake INTEGER NOT NULL DEFAULT 0,
 updated INTEGER NOT NULL, revision INTEGER NOT NULL DEFAULT 1
);
CREATE INDEX IF NOT EXISTS priority_match ON priority_items(conversation,subject_key,updated);
CREATE TABLE IF NOT EXISTS priority_candidates (
 id TEXT PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE, sent INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS priority_expiry ON priority_candidates(sent);
`

type PriorityRow struct {
	priority.Item
	ID           string `json:"id"`
	Conversation string `json:"conversation"`
	Chat         string `json:"chat"`
	Text         string `json:"text"`
	Sender       string `json:"sender"`
	Sent         int64  `json:"sent"`
	State        string `json:"state"`
	Wake         int64  `json:"wake"`
	Revision     int64  `json:"revision"`
	Rank         int    `json:"rank"`
}

func trackPriority(ctx context.Context, tx *sql.Tx, id, quote string, now time.Time) error {
	var signal priority.Signal
	var chat, sender string
	var sent int64
	err := tx.QueryRowContext(ctx, `SELECT m.conversation_id,m.sender_id,m.sent_at,substr(m.text,1,400),m.is_self,
 (m.mentions_me OR c.kind='p2p' OR c.triage_mode='vip')
 FROM messages m JOIN conversations c ON c.id=m.conversation_id WHERE m.id=? AND m.source=? AND m.type='text'`, id, prioritySource).
		Scan(&chat, &sender, &sent, &signal.Text, &signal.Self, &signal.Directed)
	if errors.Is(err, sql.ErrNoRows) {
		return nil
	}
	if err != nil {
		return err
	}
	signal.At = time.UnixMilli(sent)
	if quote != "" {
		if _, _, valid := priority.Extract(signal, quote); !valid {
			return nil
		}
		result, err := tx.ExecContext(ctx, `DELETE FROM priority_candidates WHERE id=?`, id)
		if err != nil {
			return err
		}
		if count, _ := result.RowsAffected(); count == 0 {
			return nil
		}
	}
	return recordPriority(ctx, tx, id, chat, sender, signal, quote, now, false)
}

func recordPriority(ctx context.Context, tx *sql.Tx, id, chat, sender string, signal priority.Signal, quote string, now time.Time, candidate bool) error {
	sent := ms(signal.At)
	if len(signal.Text) > 400 {
		if letters := []rune(signal.Text); len(letters) > 400 {
			signal.Text = string(letters[:400])
		}
	}
	if target := priority.CancellationKey(signal); target != "" && sender != "" && quote == "" && !signal.Self {
		_, err := tx.ExecContext(ctx, `UPDATE priority_items SET state='done',reason='对方已撤销',evidence=?,updated=?,revision=revision+1
 WHERE id=(SELECT p.id FROM priority_items p JOIN messages m ON m.id=p.evidence WHERE p.conversation=? AND p.subject_key=?
 AND m.sender_id=? AND m.is_self=0 AND m.sent_at BETWEEN ? AND ? AND p.state!='done' ORDER BY m.sent_at DESC LIMIT 1)`, id, ms(now), chat, target, sender, sent-86400000, sent)
		return err
	}
	item, key, ok := priority.Extract(signal, quote)
	if !ok {
		if candidate {
			_, err := tx.ExecContext(ctx, `DELETE FROM priority_candidates WHERE sent<?`, ms(now.Add(-24*time.Hour)))
			if err != nil {
				return err
			}
			_, err = tx.ExecContext(ctx, `INSERT INTO priority_candidates(id,sent) VALUES(?,?)`, id, sent)
			return err
		}
		return nil
	}
	if key != "" && (sender != "" || signal.Self) {
		var previous string
		var previousAt int64
		err := tx.QueryRowContext(ctx, `SELECT p.id,m.sent_at FROM priority_items p JOIN messages m ON m.id=p.evidence
 WHERE p.conversation=? AND p.subject_key=? AND m.sender_id=? AND m.is_self=? AND p.state!='done'
 AND m.sent_at>=? ORDER BY m.sent_at DESC LIMIT 1`, chat, key, sender, signal.Self, sent-86400000).Scan(&previous, &previousAt)
		if err != nil && !errors.Is(err, sql.ErrNoRows) {
			return err
		}
		if previous != "" && previous != id {
			if previousAt >= sent {
				return nil
			}
			_, err = tx.ExecContext(ctx, `UPDATE priority_items SET evidence=?,title=?,reason=?,due=CASE WHEN ?>0 THEN ? ELSE due END,
 urgent=?,updated=?,revision=revision+1 WHERE id=? AND NOT EXISTS (SELECT 1 FROM priority_items WHERE id=? OR evidence=?)`,
				id, item.Title, item.Reason, item.Due, item.Due, item.Urgent, ms(now), previous, id, id)
			return err
		}
	}
	_, err := tx.ExecContext(ctx, `INSERT INTO priority_items(id,evidence,conversation,subject_key,title,reason,due,urgent,updated)
 SELECT ?,?,?,?,?,?,?,?,? WHERE NOT EXISTS(SELECT 1 FROM priority_items WHERE evidence=?)
 ON CONFLICT(id) DO NOTHING`, id, id, chat, key, item.Title, item.Reason, item.Due, item.Urgent, ms(now), id)
	return err
}

func (s *Store) seedPriorities() error {
	ctx := context.Background()
	tx, err := s.db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	result, err := tx.Exec(`INSERT OR IGNORE INTO cursors(source,key,value) VALUES('inbox','priority_seed_v2','1')`)
	if err != nil {
		return err
	}
	if count, _ := result.RowsAffected(); count == 0 {
		return nil
	}
	now := time.Now()
	cutoff := ms(now.Add(-24 * time.Hour))
	rows, err := tx.Query(`SELECT m.id FROM inbox_conversations c CROSS JOIN messages m ON m.conversation_id=c.id
 WHERE c.source=? AND c.last_message_at>=? AND m.sent_at BETWEEN ? AND ? AND m.type='text' AND c.triage_mode!='mute'
 AND (m.is_self=1 OR (c.needs_attention=1 AND c.triage_start>0 AND m.sent_at>=c.triage_start))
 AND NOT `+isAlert+` ORDER BY m.sent_at DESC LIMIT 200`, prioritySource, cutoff, cutoff, ms(now))
	if err != nil {
		return err
	}
	var ids []string
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			rows.Close()
			return err
		}
		ids = append(ids, id)
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return err
	}
	for index := len(ids) - 1; index >= 0; index-- {
		if err := trackPriority(ctx, tx, ids[index], "", now); err != nil {
			return err
		}
	}
	return tx.Commit()
}

func (s *Store) Priorities(ctx context.Context, now time.Time) ([]PriorityRow, error) {
	rows, err := s.db.QueryContext(ctx, `SELECT p.id,p.conversation,c.title,p.title,p.reason,p.due,p.urgent,p.state,p.wake,p.revision,
 m.text,CASE WHEN m.is_self THEN '我' ELSE m.sender_name END,m.sent_at
 FROM priority_items p JOIN inbox_conversations c ON c.id=p.conversation JOIN messages m ON m.id=p.evidence
 WHERE c.source=? AND NOT `+isAlert+` AND (p.state!='done' OR p.updated>=?) ORDER BY p.updated DESC,p.id`, prioritySource, ms(now.Add(-7*24*time.Hour)))
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	items := []PriorityRow{}
	for rows.Next() {
		var item PriorityRow
		if err := rows.Scan(&item.ID, &item.Conversation, &item.Chat, &item.Title, &item.Reason, &item.Due, &item.Urgent, &item.State, &item.Wake, &item.Revision, &item.Text, &item.Sender, &item.Sent); err != nil {
			return nil, err
		}
		if item.State == "later" && item.Wake <= ms(now) {
			item.State = "open"
		}
		item.Rank = item.Item.Rank(now)
		items = append(items, item)
	}
	sort.SliceStable(items, func(left, right int) bool {
		first, second := items[left], items[right]
		if first.Rank != second.Rank {
			return first.Rank < second.Rank
		}
		return first.Due < second.Due
	})
	return items, rows.Err()
}

func (s *Store) SetPriority(ctx context.Context, id, state string, revision int64, now time.Time) error {
	var wake int64
	switch state {
	case "open", "done", "waiting":
	case "later":
		wake = ms(now.Add(time.Hour))
	default:
		return errors.New("invalid state")
	}
	s.wmu.Lock()
	defer s.wmu.Unlock()
	result, err := s.db.ExecContext(ctx, `UPDATE priority_items SET state=?,wake=?,revision=revision+1,updated=? WHERE id=? AND revision=?`, state, wake, ms(now), id, revision)
	if err != nil {
		return err
	}
	if count, _ := result.RowsAffected(); count == 0 {
		return sql.ErrNoRows
	}
	s.changed(prioritySource)
	return nil
}
