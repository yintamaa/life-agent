package store

import (
	"context"
	"database/sql"
	"time"

	"github.com/yintamaa/life-agent/pkg/memory"
)

// Count one vote per independent topic. No raw messages or model output are
// copied. A different choice restarts the streak. Explicit entries, edits,
// undo, archive and deletion always win over a guess.
const styleSchema = `
CREATE TABLE IF NOT EXISTS memory_styles(
 slot TEXT NOT NULL, choice TEXT NOT NULL, topic TEXT NOT NULL,
 observed INTEGER NOT NULL, PRIMARY KEY(slot,topic));`

// Keep legacy personal keys intact. A workspace key is host-verified, not
// derived from an inline project tag or the last directory of a path.
func styleKey(binding, slot string) string {
	if binding == "" {
		return slot
	}
	return "workspace/" + binding + "/" + slot
}

func styleBlocked(ctx context.Context, tx *sql.Tx, key string, c memory.Change) (bool, error) {
	var seen bool
	err := tx.QueryRowContext(ctx, "SELECT EXISTS(SELECT 1 FROM memory_seen WHERE fingerprint=?)", "style/"+key).Scan(&seen)
	if seen || err != nil {
		return seen, err
	}
	if c.Binding != "" {
		// Only a host-bound entry could be delivered to this worker.
		err = tx.QueryRowContext(ctx, "SELECT EXISTS(SELECT 1 FROM memory_rules WHERE binding=? AND slot=?)", c.Binding, c.Slot).Scan(&seen)
		return seen, err
	}
	rows, err := tx.QueryContext(ctx, "SELECT body FROM knowledge WHERE state='active' AND kind='偏好' AND project=''")
	if err != nil {
		return false, err
	}
	defer rows.Close()
	for rows.Next() {
		var body string
		if err := rows.Scan(&body); err != nil {
			return false, err
		}
		if memory.PreferenceSlot(body) == c.Slot {
			return true, nil
		}
	}
	return false, rows.Err()
}

func observeStyle(ctx context.Context, tx *sql.Tx, topic string, c memory.Change, now time.Time) (bool, error) {
	key := styleKey(c.Binding, c.Slot)
	if blocked, err := styleBlocked(ctx, tx, key, c); blocked || err != nil {
		return false, err
	}
	_, err := tx.ExecContext(ctx, "DELETE FROM memory_styles WHERE observed<=? OR (slot=? AND choice<>?)",
		now.AddDate(0, 0, -7).UnixMilli(), key, c.Item.Body)
	if err != nil {
		return false, err
	}
	if _, err = tx.ExecContext(ctx, "INSERT OR IGNORE INTO memory_styles VALUES(?,?,?,?)", key, c.Item.Body, topic, now.UnixMilli()); err != nil {
		return false, err
	}
	var n int
	err = tx.QueryRowContext(ctx, "SELECT count(*) FROM memory_styles WHERE slot=?", key).Scan(&n)
	return n >= 3, err
}

// ObserveStyle is called only for direct personal turns.
func (s *Store) ObserveStyle(ctx context.Context, topic string, text string) (MemoryReceipt, error) {
	return s.recordStyle(ctx, topic, text, memory.Workspace{})
}

// ObserveProjectStyle cannot fall back to personal inference if disconnected.
func (s *Store) ObserveProjectStyle(ctx context.Context, topic, text string, w memory.Workspace) (MemoryReceipt, error) {
	if w.Name == "" || w.Key == "" {
		return MemoryReceipt{}, nil
	}
	return s.recordStyle(ctx, topic, text, w)
}

// Counts and the eventual reversible entry share Learn's transaction.
func (s *Store) recordStyle(ctx context.Context, topic, text string, w memory.Workspace) (MemoryReceipt, error) {
	style, withQuestion, ok := memory.StyleInTurn(text)
	if !ok || topic == "" {
		return MemoryReceipt{}, nil
	}
	item := memory.Knowledge{Title: style.Body, Body: style.Body, Kind: "偏好", Project: w.Name}
	receipt, err := s.learn(ctx, topic, memory.Change{Item: item, Slot: style.Slot, Binding: w.Key}, true)
	receipt.WithQuestion = withQuestion && receipt.Action == "inferred"
	return receipt, err
}
