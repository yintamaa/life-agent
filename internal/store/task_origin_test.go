package store

import (
	"fmt"
	"testing"
)

func TestTaskOriginMigrationAndLimit(t *testing.T) {
	s := newStore(t)
	ctx := t.Context()
	for _, item := range []Task{
		{ID: "lead", Title: "review", Status: TaskIdle},
		{ID: "sub", ParentID: "lead", Status: TaskIdle},
		{ID: "manual", Title: "review", Status: TaskIdle, Team: &Team{Role: TeamLead, AutoStart: true}},
		{ID: "branch", Status: TaskDone},
	} {
		if err := s.CreateTask(ctx, item); err != nil {
			t.Fatal(err)
		}
	}
	_, err := s.db.Exec(`ALTER TABLE tasks DROP COLUMN automatic;
 INSERT INTO client_ops(key,status,body,created_at) VALUES('task|ux-template-hash',201,'lead',0);
 INSERT INTO workflow_runs VALUES('run','done',0,'','{"trigger":{"rule_id":"r"},"steps":[{"branches":[{"task_id":"branch"}]}]}');`)
	if err != nil {
		t.Fatal(err)
	}
	if err := s.migrateTaskOrigin(); err != nil {
		t.Fatal(err)
	}
	for _, id := range []string{"lead", "sub", "branch", "manual"} {
		item, err := s.GetTask(ctx, id)
		if err != nil || item.Automatic != (id != "manual") {
			t.Fatal(item, err)
		}
	}
	for i := range 101 {
		if err := s.CreateTask(ctx, Task{ID: fmt.Sprint(i), Status: TaskRunning, Automatic: true}); err != nil {
			t.Fatal(err)
		}
	}
	if _, err = s.db.Exec(`INSERT INTO approvals(id,task_id,tool,input,status,created_at,expires_at) VALUES('a','lead','tool','','pending',0,9999999999999)`); err != nil {
		t.Fatal(err)
	}
	for origin, id := range map[string]string{"manual": "manual", "approvals": "lead"} {
		rows, err := s.TasksByOrigin(ctx, "active", 1, origin)
		if err != nil || len(rows) != 1 || rows[0].ID != id {
			t.Fatal(origin, rows, err)
		}
	}
	if n, err := s.AutomaticCount(ctx); err != nil || n != 103 {
		t.Fatal(n, err)
	}
	if rows, err := s.ListTasks(ctx, "", 500); err != nil || len(rows) != 105 {
		t.Fatal(len(rows), err)
	}
}

func TestTaskOriginSeparatesDelegatedWorkBeforeLimit(t *testing.T) {
	s := newStore(t)
	ctx := t.Context()
	for _, task := range []Task{
		{ID: "lead", Status: TaskIdle, Team: &Team{Role: TeamLead, AutoStart: true}},
		{ID: "sub", Status: TaskRunning, ParentID: "lead", Team: &Team{Role: TeamSub}},
		{ID: "note", Status: TaskRunning, ParentID: "main", Team: &Team{Role: TeamNote}},
		{ID: "old-sub", Status: TaskRunning, Team: &Team{Role: TeamSub}},
		{ID: "old-note", Status: TaskRunning, Team: &Team{Role: TeamNote}},
		{ID: "child", Status: TaskRunning, ParentID: "missing"},
		{ID: "closed", Status: TaskDone, ParentID: "lead"},
	} {
		if err := s.CreateTask(ctx, task); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := s.db.Exec(`INSERT INTO approvals(id,task_id,tool,input,status,created_at,expires_at) VALUES('approval','sub','tool','','pending',0,9999999999999)`); err != nil {
		t.Fatal(err)
	}
	for origin, id := range map[string]string{"manual": "lead", "approvals": "sub"} {
		rows, err := s.TasksByOrigin(ctx, "active", 1, origin)
		if err != nil || len(rows) != 1 || rows[0].ID != id {
			t.Fatal(origin, rows, err)
		}
	}
	if rows, err := s.TasksByOrigin(ctx, "active", 100, "automatic"); err != nil || len(rows) != 5 {
		t.Fatal(rows, err)
	}
	if count, err := s.AutomaticCount(ctx); err != nil || count != 5 {
		t.Fatal(count, err)
	}
	if children, err := s.ChildTasks(ctx, "lead"); err != nil || len(children) != 2 {
		t.Fatal(children, err)
	}
	if sub, err := s.GetTask(ctx, "sub"); err != nil || sub.Automatic || sub.PendingApprovals != 1 {
		t.Fatal(sub, err)
	}
}
