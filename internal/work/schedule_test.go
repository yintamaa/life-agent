package work

import (
	"sync"
	"testing"
	"time"

	"github.com/yintamaa/life-agent/internal/store"
)

func TestWorkflowScheduleSurvivesPauseAndBacklog(t *testing.T) {
	m, rt := automationTest(t)
	ctx := t.Context()
	spec := store.TemplateSpec{Kind: store.Workflow, Name: "check", Prompt: "scheduled", IntervalMinutes: 5, DraftReply: true, Steps: []store.Step{{Agent: "dev", Instruction: "go", Confirm: true}}}
	template, err := m.SaveTemplate(ctx, "", spec)
	if err != nil {
		t.Fatal(err)
	}
	due := template.NextAt.Add(time.Hour)
	var workers sync.WaitGroup
	for range 8 {
		workers.Go(func() { m.tickAutomation(ctx, due) })
	}
	workers.Wait()
	runs, err := m.store.WorkflowRuns(ctx, false)
	if err != nil || len(runs) != 1 {
		t.Fatal(runs, err)
	}
	r := runs[0]
	if r.State != store.RunWaiting || r.DraftReply || r.ConversationID != "" || r.ScheduledAt == nil || !r.ScheduledAt.Equal(*template.NextAt) || r.Instruction != "scheduled" {
		t.Fatal(r)
	}
	current, err := m.store.Template(ctx, template.ID)
	if err != nil || !current.NextAt.Equal(due.Add(5*time.Minute)) || current.LastScheduledID != r.ID {
		t.Fatal(current, err)
	}
	m.tickAutomation(ctx, *current.NextAt)
	next, err := m.store.Template(ctx, current.ID)
	if err != nil || next.SkippedTicks != 1 || next.LastScheduledID != r.ID {
		t.Fatal(next, err)
	}
	if _, err = m.WorkflowAction(ctx, r.ID, "cancel", r.Revision); err != nil {
		t.Fatal(err)
	}
	m.tickAutomation(ctx, *next.NextAt)
	paused, err := m.store.Template(ctx, current.ID)
	if err != nil || !paused.Paused || paused.NextAt != nil || paused.LastError == "" {
		t.Fatal(paused, err)
	}
	spec.Prompt = "after-resume"
	spec.Steps[0].Confirm = false
	changed, err := m.SaveTemplate(ctx, current.ID, spec)
	if err != nil || !changed.Paused || changed.NextAt != nil {
		t.Fatal(changed, err)
	}
	resumed, err := m.SetSchedulePaused(ctx, current.ID, false)
	if err != nil {
		t.Fatal(err)
	}
	m.tickAutomation(ctx, *resumed.NextAt)
	latest, err := m.store.Template(ctx, current.ID)
	if err != nil || latest.LastScheduledID == r.ID {
		t.Fatal(latest, err)
	}
	started, err := m.store.WorkflowRun(ctx, latest.LastScheduledID)
	if err != nil || started.State != store.RunRunning {
		t.Fatal(started, err)
	}
	task := started.Steps[0].TaskID
	waitStatus(t, m.store, task, store.TaskIdle)
	m.tickAutomation(ctx, *resumed.NextAt)
	if got := rt.prompts(task); len(got) != 1 {
		t.Fatal(got)
	}
	if done, err := m.store.WorkflowRun(ctx, started.ID); err != nil || done.State != store.RunDone || done.Instruction != "after-resume" {
		t.Fatal(done, err)
	}
}

func TestStaleScheduledReservationRejected(t *testing.T) {
	m, _ := automationTest(t)
	ctx := t.Context()
	spec := store.TemplateSpec{Kind: store.Workflow, Name: "check", IntervalMinutes: 5, Steps: []store.Step{{Agent: "dev", Instruction: "go"}}}
	tmpl, err := m.SaveTemplate(ctx, "", spec)
	if err != nil {
		t.Fatal(err)
	}
	pending := store.WorkflowRun{ID: "late", ScheduledAt: tmpl.NextAt, State: store.RunWaiting}
	if _, err = m.SetSchedulePaused(ctx, tmpl.ID, true); err != nil {
		t.Fatal(err)
	}
	if ok, err := m.store.CommitScheduledRun(ctx, tmpl, &pending); err != nil || ok {
		t.Fatal(ok, err)
	}
	if list, err := m.store.WorkflowRuns(ctx, false); err != nil || len(list) != 0 {
		t.Fatal(list, err)
	}
}
