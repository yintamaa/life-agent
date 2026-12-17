package store

import (
	"path/filepath"
	"testing"
	"time"

	"github.com/yintamaa/life-agent/internal/triage"
)

func TestReceiptFailureAndReplay(t *testing.T) {
	ctx := t.Context()
	path := filepath.Join(t.TempDir(), "receipt.db")
	tri, _ := triage.New(triage.Config{})
	open := func() *Store {
		s, err := Open(path, tri)
		if err != nil {
			t.Fatal(err)
		}
		return s
	}
	s := open()
	defer func() { s.Close() }()
	if err := s.CreateTask(ctx, Task{ID: "task", Node: "remote", Status: TaskRunning}); err != nil {
		t.Fatal(err)
	}
	position := func() string {
		v, err := s.Cursor(ctx, "node:remote", "acked")
		if err != nil {
			t.Fatal(err)
		}
		return v
	}
	check := func(cursor, status string, events, approvals int) {
		t.Helper()
		task, err := s.GetTask(ctx, "task")
		if err != nil {
			t.Fatal(err)
		}
		entries, err := s.TaskEvents(ctx, "task", 0, 500)
		if err != nil || position() != cursor || task.Status != status || len(entries) != events || task.PendingApprovals != approvals {
			t.Fatalf("position=%q status=%q events=%d approvals=%d err=%v", position(), task.Status, len(entries), task.PendingApprovals, err)
		}
	}
	commit := func(r TaskReceipt, want bool) {
		t.Helper()
		if applied, err := s.CommitReceipt(ctx, r); err != nil || applied != want {
			t.Fatal(applied, err)
		}
	}
	approval := TaskReceipt{Cursor: &NodeCursor{Node: "remote", Key: "acked", Seq: 1}, TaskID: "task", Type: "approval", At: time.Now(),
		Approval: &Approval{TaskID: "task", ID: "approval", ExpiresAt: time.Now().Add(time.Hour)},
		Patch:    &TaskPatch{Status: sp(TaskWaiting)}}
	// Force the last write to fail. Neither the approval nor the cursor nor
	// the visible event can survive on its own.
	if _, err := s.db.Exec(`CREATE TRIGGER fail_patch BEFORE UPDATE ON tasks BEGIN SELECT RAISE(ABORT,'interrupted'); END`); err != nil {
		t.Fatal(err)
	}
	if applied, err := s.CommitReceipt(ctx, approval); applied || err == nil {
		t.Fatal("trigger should abort")
	}
	check("", TaskRunning, 0, 0)
	if _, err := s.db.Exec("DROP TRIGGER fail_patch"); err != nil {
		t.Fatal(err)
	}
	commit(approval, true)
	check("1", TaskWaiting, 1, 1)
	if err := s.Close(); err != nil {
		t.Fatal(err)
	}
	s = open()
	commit(approval, false)
	check("1", TaskWaiting, 1, 1)
	result := TaskReceipt{Cursor: &NodeCursor{Node: "remote", Key: "acked", Seq: 2}, TaskID: "task", Type: "result", At: time.Now(),
		Payload: map[string]any{"text": "complete", "cost_usd": .25}, Patch: &TaskPatch{Result: sp("complete")}}
	commit(result, true)
	if err := s.Close(); err != nil {
		t.Fatal(err)
	}
	s = open()
	commit(result, false)
	end := TaskReceipt{Cursor: &NodeCursor{Node: "remote", Key: "acked", Seq: 3}, TaskID: "task", Type: "state", EndTurn: true, At: time.Now(), Patch: &TaskPatch{Status: sp(TaskIdle)}}
	commit(end, true)
	commit(approval, false)
	commit(end, false)
	check("3", TaskIdle, 3, 0)
	usage, err := s.ResidentUsage(ctx, Template{TaskID: "task"})
	if err != nil || usage.Results != 1 || usage.CostUSD != .25 {
		t.Fatal(usage, err)
	}
	wrong := end
	wrong.Cursor = &NodeCursor{Node: "other", Key: "acked", Seq: 4}
	if ok, err := s.CommitReceipt(ctx, wrong); err == nil || ok {
		t.Fatal("accepted another node")
	}
	if cur, err := s.Cursor(ctx, "node:other", "acked"); err != nil || cur != "" {
		t.Fatal(cur, err)
	}
	check("3", TaskIdle, 3, 0)
}
