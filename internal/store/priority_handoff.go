package store

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"time"

	"github.com/yintamaa/life-agent/pkg/priority"
)

// The request and its reply have their own event numbers even when the
// assistant is now answering a different message. A negative reply means the
// outcome is uncertain. Never treat a later successful turn as its answer.
const receiptColumns = `coalesce(h.task_id,''),coalesce(h.request_seq,0),max(0,coalesce(h.reply_seq,0)),coalesce(h.revision,0),
 CASE WHEN h.task_id IS NULL THEN ''
 WHEN h.reply_seq>0 THEN 'replied'
 WHEN h.reply_seq<0 OR host.id IS NULL OR NOT json_valid(host.team) THEN 'check'
 WHEN json_extract(host.team,'$.priorities.active.id')=h.item_id
 AND coalesce(json_extract(host.team,'$.priorities.active.personal'),0)=h.personal
 AND json_extract(host.team,'$.priorities.active.revision')=h.revision
 THEN CASE host.status WHEN 'waiting_approval' THEN 'approval' WHEN 'failed' THEN 'check'
 WHEN 'cancelled' THEN 'check' WHEN 'queued' THEN 'queued' ELSE 'working' END
 WHEN EXISTS(SELECT 1 FROM json_each(host.team,'$.priorities.pending') q
 WHERE json_extract(q.value,'$.id')=h.item_id AND coalesce(json_extract(q.value,'$.personal'),0)=h.personal
 AND json_extract(q.value,'$.revision')=h.revision) THEN 'queued'
 ELSE 'check' END`

var ErrPriorityChanged = errors.New("事项已更新或撤销，请先核对最新内容")
var ErrPrioritySent = errors.New("这件事已交给小刺，请先查看原会话")

// Link only an item the user could still see and delegate from Today.
// A second device, stale form, or lost HTTP response must not dispatch twice.
func linkPriorityInput(ctx context.Context, tx *sql.Tx, task string, from priority.Ref, event map[string]any) error {
	var valid bool
	var err error
	if from.Personal {
		err = tx.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM personal_todos t WHERE t.id=? AND t.revision=? AND t.done=0
 AND NOT EXISTS(SELECT 1 FROM priority_items p WHERE t.id='message:'||p.id AND p.conversation=t.conversation))`, from.ID, from.Revision).Scan(&valid)
	} else {
		err = tx.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM priority_items p JOIN inbox_conversations c ON c.id=p.conversation
 WHERE p.id=? AND p.revision=? AND (p.state='open' OR (p.state='later' AND p.wake<=?))
 AND p.reason!='对方已撤销' AND NOT `+isAlert+`
 AND NOT EXISTS(SELECT 1 FROM personal_todos t WHERE t.id='message:'||p.id AND t.conversation=p.conversation AND t.done=1))`, from.ID, from.Revision, time.Now().UnixMilli()).Scan(&valid)
	}
	if err != nil {
		return err
	}
	if !valid {
		return ErrPriorityChanged
	}
	event["mode"] = "priority"
	b, err := json.Marshal(event)
	if err != nil {
		return err
	}
	seq, err := appendTaskEvent(ctx, tx, task, "user", b, time.Now())
	if err != nil {
		return err
	}
	res, err := tx.ExecContext(ctx, `INSERT INTO priority_handoffs(item_id,personal,revision,task_id,request_seq) VALUES(?,?,?,?,?)
 ON CONFLICT(item_id,personal) DO UPDATE SET revision=excluded.revision,task_id=excluded.task_id,request_seq=excluded.request_seq,reply_seq=0
 WHERE priority_handoffs.revision<excluded.revision AND priority_handoffs.reply_seq>0`, from.ID, from.Personal, from.Revision, task, seq)
	if err != nil {
		return err
	}
	if n, err := res.RowsAffected(); err != nil {
		return err
	} else if n == 0 {
		return ErrPrioritySent
	}
	return nil
}

// CreatePriorityTask commits the first input and the new main thread together.
func (s *Store) CreatePriorityTask(ctx context.Context, t Task, event map[string]any) error {
	if t.Team == nil || t.Team.Role != TeamMain || t.Team.Priorities.Active == nil || event == nil {
		return ErrPriorityChanged
	}
	return s.createLinkedTask(ctx, t, "", event)
}

// Both the receipt and the inbox it describes must survive, or neither.
func (s *Store) updatePriorityTask(ctx context.Context, task string, p TaskPatch, change func(*sql.Tx) error) error {
	s.wmu.Lock()
	defer s.wmu.Unlock()
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if err = s.updateTaskLocked(ctx, tx, task, p); err != nil {
		return err
	}
	if err = change(tx); err != nil {
		return err
	}
	if err = tx.Commit(); err != nil {
		return err
	}
	s.changed("tasks")
	return nil
}

func (s *Store) QueuePriority(ctx context.Context, task string, p TaskPatch, event map[string]any) error {
	if p.Team == nil || p.Team.Role != TeamMain || event == nil {
		return ErrPriorityChanged
	}
	from, ok := p.Team.Priorities.Pending[len(p.Team.Inbox)-1]
	if !ok {
		return ErrPriorityChanged
	}
	return s.updatePriorityTask(ctx, task, p, func(tx *sql.Tx) error {
		return linkPriorityInput(ctx, tx, task, from, event)
	})
}

func (s *Store) FinishPriority(ctx context.Context, task string, tm Team, from priority.Ref, reply int64) error {
	tm.PendingOutcome = false
	return s.updatePriorityTask(ctx, task, TaskPatch{Team: &tm}, func(tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, `UPDATE priority_handoffs SET reply_seq=CASE WHEN ?>request_seq THEN ? ELSE -1 END
 WHERE task_id=? AND item_id=? AND revision=? AND personal=? AND reply_seq=0`, reply, reply, task, from.ID, from.Revision, from.Personal)
		return err
	})
}
