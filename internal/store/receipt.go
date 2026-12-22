package store

import (
	"context"
	"encoding/json"
	"errors"
	"strconv"
	"time"
)

// NodeCursor identifies one frame from a persistent node outbox.
type NodeCursor struct {
	Node, Key string
	Seq       int64
}

// TaskReceipt is the complete durable effect of a node event. Cursor is
// absent for in-process nodes and for inferred interruptions on reconnect.
type TaskReceipt struct {
	Cursor       *NodeCursor
	TaskID, Type string
	Payload      any
	At           time.Time
	Patch        *TaskPatch
	Approval     *Approval
	EndTurn      bool
	Restart      []byte // private restart ticket, committed with its outbox cursor
}

// CommitReceipt never makes an event visible without its state transition
// and acknowledgement position. A retransmission returns false, including
// after a crash between committing this transaction and writing the ACK.
func (s *Store) CommitReceipt(ctx context.Context, r TaskReceipt) (bool, error) {
	b, err := json.Marshal(r.Payload)
	if err != nil {
		return false, err
	}
	s.wmu.Lock()
	defer s.wmu.Unlock()
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return false, err
	}
	defer tx.Rollback()
	if c := r.Cursor; c != nil {
		result, err := tx.ExecContext(ctx, `INSERT INTO cursors(source,key,value) VALUES(?,?,?)
 ON CONFLICT(source,key) DO UPDATE SET value=excluded.value WHERE CAST(cursors.value AS INTEGER)<?`, "node:"+c.Node, c.Key, strconv.FormatInt(c.Seq, 10), c.Seq)
		if err != nil {
			return false, err
		}
		changed, err := result.RowsAffected()
		if err != nil || changed == 0 {
			return false, err
		}
		var owned bool
		if err := tx.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM tasks WHERE id=? AND node=?)`, r.TaskID, c.Node).Scan(&owned); err != nil {
			return false, err
		}
		if !owned {
			return false, errors.New("event task does not belong to the connected node")
		}
	}
	if len(r.Restart) > 0 {
		if _, err := tx.ExecContext(ctx, "INSERT INTO task_restart(task_id,payload) VALUES (?,?)", r.TaskID, r.Restart); err != nil {
			return false, err
		}
	}
	if r.Approval != nil {
		if r.Approval.TaskID != r.TaskID {
			return false, errors.New("approval task mismatch")
		}
		if err := insertApproval(ctx, tx, *r.Approval); err != nil {
			return false, err
		}
	}
	if _, err := appendTaskEvent(ctx, tx, r.TaskID, r.Type, b, r.At); err != nil {
		return false, err
	}
	if r.EndTurn {
		// A process can stop after recording a lead's answer but before
		// afterTurn runs. Mark only actual receipts, never a previous plan
		// left over when dispatch of a summary was interrupted.
		if _, err := tx.ExecContext(ctx, `UPDATE tasks SET team=json_set(team,'$.pending_outcome',json('true'))
 WHERE id=? AND team<>'' AND json_extract(NULLIF(team,''),'$.role')=? AND json_extract(NULLIF(team,''),'$.phase') IN (?,?)`,
			r.TaskID, TeamLead, PhasePlanning, PhaseSummarizing); err != nil {
			return false, err
		}
		if _, err := tx.ExecContext(ctx, `UPDATE approvals SET status='expired' WHERE task_id=? AND status='pending'`, r.TaskID); err != nil {
			return false, err
		}
	}
	if r.Patch != nil {
		if err := s.updateTaskLocked(ctx, tx, r.TaskID, *r.Patch); err != nil {
			return false, err
		}
	}
	if err := tx.Commit(); err != nil {
		return false, err
	}
	s.changed("tasks")
	return true, nil
}
