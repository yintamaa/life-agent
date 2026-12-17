package work

import (
	"strings"
	"testing"
	"time"

	"github.com/yintamaa/life-agent/internal/store"
	"github.com/yintamaa/life-agent/pkg/agent"
)

func TestWorkflowConditionalJoin(t *testing.T) {
	m, rt := automationTest(t)
	ctx := t.Context()
	rt.reply = func(sp agent.Spec) string {
		switch {
		case strings.Contains(sp.Prompt, "当前步骤：classify"):
			return "  URGENT\n"
		case strings.Contains(sp.Prompt, "本分支只负责：source"):
			return "A"
		case strings.Contains(sp.Prompt, "本分支只负责：impact"):
			return "B"
		default:
			return "final"
		}
	}
	flow, err := m.SaveTemplate(ctx, "", store.TemplateSpec{Name: "review", Kind: store.Workflow, Steps: []store.Step{
		{Agent: "lead", Instruction: "classify"},
		{Agent: "dev", Instruction: "routine", When: &store.Condition{From: 1, Op: "not_contains", Value: "urgent"}, Confirm: true},
		{Instruction: "review", Parallel: []store.Branch{{Agent: "lead", Instruction: "source"}, {Agent: "dev", Instruction: "impact"}}, When: &store.Condition{From: 1, Op: "equals", Value: "urgent"}, Confirm: true},
		{Agent: "dev", Instruction: "finish", When: &store.Condition{From: 3, Op: "contains", Value: "B"}},
	}})
	if err != nil {
		t.Fatal(err)
	}
	r, err := m.StartWorkflow(ctx, flow.ID, "goal", "", "key")
	if err != nil {
		t.Fatal(err)
	}
	waitStatus(t, m.store, r.Steps[0].TaskID, store.TaskIdle)
	m.tickAutomation(ctx, time.Now())
	r, err = m.store.WorkflowRun(ctx, r.ID)
	if err != nil || r.State != store.RunWaiting || r.Current != 2 || r.Steps[1].TaskID != "" || r.Steps[1].Skipped == "" {
		t.Fatal(r, err)
	}
	r, err = m.WorkflowAction(ctx, r.ID, "confirm", r.Revision)
	if err != nil || len(r.Steps[2].Branches) != 2 {
		t.Fatal(r, err)
	}
	for _, b := range r.Steps[2].Branches {
		waitStatus(t, m.store, b.TaskID, store.TaskIdle)
		if err := m.Continue(ctx, b.TaskID, "replace"); err == nil {
			t.Fatal("overwrote active branch")
		}
		if err := m.Close(ctx, b.TaskID); err == nil {
			t.Fatal("closed active branch")
		}
		prompts := rt.prompts(b.TaskID)
		if len(prompts) != 1 || !strings.Contains(prompts[0], "URGENT") {
			t.Fatal(prompts)
		}
	}
	m.tickAutomation(ctx, time.Now())
	r, err = m.store.WorkflowRun(ctx, r.ID)
	if err != nil || r.Current != 3 || r.State != store.RunRunning {
		t.Fatal(r, err)
	}
	id := r.Steps[3].TaskID
	waitStatus(t, m.store, id, store.TaskIdle)
	if got := rt.prompts(id); len(got) != 1 || !strings.Contains(got[0], "lead\nA\n### 分支 2 · dev\nB") {
		t.Fatal(got)
	}
	m.tickAutomation(ctx, time.Now())
	if final, err := m.store.WorkflowRun(ctx, r.ID); err != nil || final.State != store.RunDone {
		t.Fatal(final, err)
	}
}

func TestWorkflowParallelRetriesOnlyFailures(t *testing.T) {
	m, rt := automationTest(t)
	ctx := t.Context()
	flow, err := m.SaveTemplate(ctx, "", store.TemplateSpec{Name: "retry", Kind: store.Workflow, Steps: []store.Step{
		{Instruction: "review", Parallel: []store.Branch{{Agent: "dev", Instruction: "inspect"}, {Agent: "secret", Instruction: "offline"}}},
	}})
	if err != nil {
		t.Fatal(err)
	}
	r, err := m.StartWorkflow(ctx, flow.ID, "", "", "key")
	if err != nil {
		t.Fatal(err)
	}
	id := r.Steps[0].Branches[0].TaskID
	waitStatus(t, m.store, id, store.TaskIdle)
	m.tickAutomation(ctx, time.Now())
	r, err = m.store.WorkflowRun(ctx, r.ID)
	if err != nil || r.State != store.RunFailed || !r.Steps[0].Branches[0].Done || r.Steps[0].Branches[1].Error == "" {
		t.Fatal(r, err)
	}
	original := r.Steps[0].Branches[0].Output
	if err := m.store.UpdateTask(ctx, id, store.TaskPatch{Result: ptr("tampered")}); err != nil {
		t.Fatal(err)
	}
	m.Wait()
	m.Presets[2].Node, m.Presets[2].Workspace = "mac", "repo"
	r, err = m.WorkflowAction(ctx, r.ID, "retry", r.Revision)
	if err != nil {
		t.Fatal(err)
	}
	other := r.Steps[0].Branches[1].TaskID
	waitStatus(t, m.store, other, store.TaskIdle)
	m.tickAutomation(ctx, time.Now())
	final, err := m.store.WorkflowRun(ctx, r.ID)
	if err != nil || final.State != store.RunDone || !strings.Contains(final.Steps[0].Output, original) || len(rt.prompts(id)) != 1 || len(rt.prompts(other)) != 1 {
		t.Fatal(final, err)
	}
}

func TestWorkflowRejectInvalidConditionsAndBranches(t *testing.T) {
	m, _ := automationTest(t)
	a := store.Step{Agent: "dev", Instruction: "first"}
	b := store.Branch{Agent: "dev", Instruction: "read"}
	for _, bad := range []store.Step{
		{Agent: "dev", Instruction: "check", When: &store.Condition{From: 2, Op: "equals", Value: "ok"}},
		{Agent: "dev", Instruction: "check", When: &store.Condition{From: 1, Op: "exec", Value: "test"}},
		{Instruction: "check", Parallel: []store.Branch{b}},
		{Instruction: "check", Agent: "dev", Parallel: []store.Branch{b, b}},
		{Instruction: "check", Parallel: []store.Branch{b, {Agent: "unknown", Instruction: "unknown"}}},
	} {
		if _, err := m.SaveTemplate(t.Context(), "", store.TemplateSpec{Kind: store.Workflow, Name: "bad", Steps: []store.Step{a, bad}}); err == nil {
			t.Fatal(bad)
		}
	}
	c := store.Condition{From: 1, Op: "not_contains", Value: "danger"}
	for _, result := range []store.RunStep{{Skipped: "skipped"}, {Output: ""}, {Output: "partial", Truncated: true}} {
		if (&store.WorkflowRun{Current: 1, Steps: []store.RunStep{result}}).SkipReason(c) == "" {
			t.Fatal("negative test on unavailable output")
		}
	}
}

func TestScheduledParallelRestoresPartialReservation(t *testing.T) {
	m, rt := automationTest(t)
	ctx := t.Context()
	spec := store.TemplateSpec{Kind: store.Workflow, Name: "check", IntervalMinutes: 5, Steps: []store.Step{
		{Instruction: "review", Parallel: []store.Branch{{Agent: "dev", Instruction: "read"}, {Agent: "lead", Instruction: "verify"}}},
	}}
	tmpl, err := m.SaveTemplate(ctx, "", spec)
	if err != nil {
		t.Fatal(err)
	}
	steps, err := m.workflowSteps(ctx, spec.Steps)
	if err != nil {
		t.Fatal(err)
	}
	run := store.WorkflowRun{ID: "interrupted", TemplateID: tmpl.ID, Name: tmpl.Name, Steps: steps, State: store.RunRunning, ScheduledAt: tmpl.NextAt, CreatedAt: time.Now()}
	run.Steps[0].Reserve(reservedTaskID)
	tmpl.LastScheduledID = run.ID
	tmpl.NextAt = nextDeadline(tmpl, tmpl.NextAt.Add(2300*time.Millisecond))
	if !tmpl.NextAt.Equal(run.ScheduledAt.Add(5 * time.Minute)) {
		t.Fatalf("interval drifted: %v", tmpl.NextAt)
	}
	if ok, err := m.store.CommitScheduledRun(ctx, tmpl, &run); !ok || err != nil {
		t.Fatal(ok, err)
	}
	left, right := run.Steps[0].Branches[0].TaskID, run.Steps[0].Branches[1].TaskID
	if _, err := m.createStepTask(ctx, &run, "dev", "review", left); err != nil {
		t.Fatal(err)
	}
	waitStatus(t, m.store, left, store.TaskIdle)
	if err := m.RecoverLocalAutomation(ctx, "mac"); err != nil {
		t.Fatal(err)
	}
	m.tickAutomation(ctx, time.Now())
	waitStatus(t, m.store, right, store.TaskIdle)
	m.tickAutomation(ctx, time.Now())
	done, err := m.store.WorkflowRun(ctx, run.ID)
	if err != nil || done.State != store.RunDone || len(rt.prompts(left)) != 1 || len(rt.prompts(right)) != 1 {
		t.Fatal(done, err)
	}
}

func TestParallelCancelStopsAllBranches(t *testing.T) {
	m, rt := automationTest(t)
	m.Wait()
	ctx := t.Context()
	link, err := m.link("mac")
	if err != nil {
		t.Fatal(err)
	}
	link.(LocalLink).N.RegisterRuntime(blockingCrew{rt})
	flow, err := m.SaveTemplate(ctx, "", store.TemplateSpec{Kind: store.Workflow, Name: "cancel", Steps: []store.Step{
		{Instruction: "## 团队任务", Parallel: []store.Branch{{Agent: "dev", Instruction: "read"}, {Agent: "lead", Instruction: "verify"}}},
		{Agent: "dev", Instruction: "never"},
	}})
	if err != nil {
		t.Fatal(err)
	}
	r, err := m.StartWorkflow(ctx, flow.ID, "", "", "")
	if err != nil {
		t.Fatal(err)
	}
	stopped, err := m.WorkflowAction(ctx, r.ID, "cancel", r.Revision)
	if err != nil || stopped.State != store.RunCancelled || stopped.Error != "" {
		t.Fatal(stopped, err)
	}
	for _, b := range r.Steps[0].Branches {
		waitStatus(t, m.store, b.TaskID, store.TaskCanceled)
	}
	m.tickAutomation(ctx, time.Now())
	final, err := m.store.WorkflowRun(ctx, r.ID)
	if err != nil || final.State != store.RunCancelled || final.Steps[1].TaskID != "" {
		t.Fatal(final, err)
	}
}

func TestConditionsIgnoreBranchLabelsAndIncompleteAnswers(t *testing.T) {
	r := &store.WorkflowRun{Current: 1, Steps: []store.RunStep{{
		Step:     store.Step{Parallel: []store.Branch{{Agent: "approved"}, {Agent: "check"}}},
		Branches: []store.BranchResult{{Done: true, Output: "waiting"}, {Done: true, Output: "ready"}},
		Output:   "### 分支 1 · approved\nwaiting\n### 分支 2 · check\nready",
	}}}
	if r.SkipReason(store.Condition{From: 1, Op: "contains", Value: "approved"}) == "" {
		t.Fatal("Agent name counted as approval")
	}
	if reason := r.SkipReason(store.Condition{From: 1, Op: "equals", Value: "WAITING\nready"}); reason != "" {
		t.Fatal(reason)
	}
	r.Steps[0].Branches[1].Output = "  "
	for _, op := range []string{"not_contains", "not_equals"} {
		if r.SkipReason(store.Condition{From: 1, Op: op, Value: "rejected"}) == "" {
			t.Fatal("missing answer passed negative check")
		}
	}
}
