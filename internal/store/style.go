package store

import (
	"context"
	"database/sql"
	"time"

	"github.com/yintamaa/life-agent/pkg/memory"
)

// Count one vote per personal topic. No raw messages or model output are
// copied. A different choice restarts the streak. Explicit entries, edits,
// undo, archive and deletion always win over a guess.
const styleSchema = `
CREATE TABLE IF NOT EXISTS memory_styles(
 slot TEXT NOT NULL, choice TEXT NOT NULL, topic TEXT NOT NULL,
 observed INTEGER NOT NULL, PRIMARY KEY(slot,topic));`

func styleBlocked(ctx context.Context, tx *sql.Tx, slot string) (bool, error) {
	var seen bool
	err := tx.QueryRowContext(ctx, "SELECT EXISTS(SELECT 1 FROM memory_seen WHERE fingerprint=?)", "style/"+slot).Scan(&seen)
	if seen || err != nil {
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
		if memory.PreferenceSlot(body) == slot {
			return true, nil
		}
	}
	return false, rows.Err()
}

func observeStyle(ctx context.Context, tx *sql.Tx, topic string, style memory.Style, now time.Time) (bool, error) {
	if blocked, err := styleBlocked(ctx, tx, style.Slot); blocked || err != nil {
		return false, err
	}
	_, err := tx.ExecContext(ctx, "DELETE FROM memory_styles WHERE observed<=? OR (slot=? AND choice<>?)",
		now.AddDate(0, 0, -7).UnixMilli(), style.Slot, style.Body)
	if err != nil {
		return false, err
	}
	if _, err = tx.ExecContext(ctx, "INSERT OR IGNORE INTO memory_styles VALUES(?,?,?,?)", style.Slot, style.Body, topic, now.UnixMilli()); err != nil {
		return false, err
	}
	var n int
	err = tx.QueryRowContext(ctx, "SELECT count(*) FROM memory_styles WHERE slot=?", style.Slot).Scan(&n)
	return n >= 3, err
}

// ObserveStyle is called only for direct private turns. All intermediate
// counts and the eventual reversible entry share Learn's transaction.
func (s *Store) ObserveStyle(ctx context.Context, topic string, text string) (MemoryReceipt, error) {
	style, ok := memory.ResponseStyle(text)
	withQuestion := !ok
	if withQuestion {
		style, ok = memory.StyleAfterQuestion(text)
	}
	if !ok || topic == "" {
		return MemoryReceipt{}, nil
	}
	item := memory.Knowledge{Title: style.Body, Body: style.Body, Kind: "偏好"}
	receipt, err := s.learn(ctx, topic, memory.Change{Item: item, Slot: style.Slot}, &style)
	receipt.WithQuestion = withQuestion && receipt.Action == "inferred"
	return receipt, err
}
