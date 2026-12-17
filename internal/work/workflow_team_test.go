package work

import (
	"context"
	"strings"
	"testing"
	"time"

	"github.com/yintamaa/life-agent/internal/agent"
	"github.com/yintamaa/life-agent/internal/model"
	"github.com/yintamaa/life-agent/internal/store"
)

func TestWorkflowPlanRevisionAndCancel(t *testing.T) {
	m, rt := automationTest(t)
	ctx := t.Context()
	rt.reply = func(sp agent.Spec) string {
		switch {
		case strings.Contains(sp.Prompt, "## 第 1 轮子任务"):
			return "review completed"
		case strings.Contains(sp.Prompt, "当前步骤：plan") || sp.Prompt == "adjust":
			return "```team-plan\n" + `{"subtasks":[{"agent":"dev","instruction":"verify"}]}` + "\n```"
		default:
			return "done"
		}
	}
	team, err := m.SaveTemplate(ctx, "", store.TemplateSpec{Name: "duo", Kind: store.Roster, Agent: "lead", Members: []string{"dev"}})
	if err != nil {
		t.Fatal(err)
	}
	flow, err := m.SaveTemplate(ctx, "", store.TemplateSpec{Name: "check", Kind: store.Workflow, Steps: []store.Step{
		{TeamID: team.ID, Instruction: "plan"}, {Agent: "dev", Instruction: "next"},
	}})
	if err != nil {
		t.Fatal(err)
	}
	for _, stop := range []bool{true, false} {
		r, err := m.StartWorkflow(ctx, flow.ID, "", "", "")
		if err != nil {
			t.Fatal(err)
		}
		id := r.Steps[0].TaskID
		first := waitPhase(t, m.store, id, store.PhasePlanReady)
		m.tickAutomation(ctx, time.Now())
		got, err := m.store.WorkflowRun(ctx, r.ID)
		if err != nil || got.Current != 0 || got.Steps[1].TaskID != "" {
			t.Fatal("advanced past plan", got, err)
		}
		if n, err := m.store.WaitingWorkflows(ctx); err != nil || n != 1 {
			t.Fatal(n, err)
		}
		history, err := m.store.WorkflowHistory(ctx, "")
		if err != nil {
			t.Fatal(err)
		}
		var phase string
		for _, item := range history {
			if item.ID == r.ID {
				phase = item.TeamPhase
			}
		}
		if phase != store.PhasePlanReady {
			t.Fatalf("history phase = %q", phase)
		}
		if err := m.Continue(ctx, id, "adjust"); err != nil {
			t.Fatal(err)
		}
		revised := waitPhase(t, m.store, id, store.PhasePlanReady)
		if revised.Team.PlanID == first.Team.PlanID {
			t.Fatal("plan ID reused")
		}
		if err := m.StartTeamPlan(ctx, id, first.Team.PlanID); err == nil {
			t.Fatal("dispatched stale plan")
		}
		if stop {
			r, err = m.WorkflowAction(ctx, r.ID, "cancel", r.Revision)
			if err != nil || r.State != store.RunCancelled {
				t.Fatal(r, err)
			}
			if err := m.StartTeamPlan(ctx, id, revised.Team.PlanID); err == nil {
				t.Fatal("dispatched after cancellation")
			}
			if kids, err := m.store.ChildTasks(ctx, id); err != nil || len(kids) != 0 {
				t.Fatal(kids, err)
			}
			continue
		}
		if err := m.StartTeamPlan(ctx, id, revised.Team.PlanID); err != nil {
			t.Fatal(err)
		}
		waitPhase(t, m.store, id, store.PhaseDone)
		m.tickAutomation(ctx, time.Now())
		r, err = m.store.WorkflowRun(ctx, r.ID)
		if err != nil || r.Current != 1 || r.Steps[0].Output != "review completed" {
			t.Fatal(r, err)
		}
		next := r.Steps[1].TaskID
		waitStatus(t, m.store, next, store.TaskIdle)
		if prompts := rt.prompts(next); len(prompts) != 1 || !strings.Contains(prompts[0], "review completed") || strings.Contains(prompts[0], "team-plan") {
			t.Fatal(prompts)
		}
		m.tickAutomation(ctx, time.Now())
		if r, err = m.store.WorkflowRun(ctx, r.ID); err != nil || r.State != store.RunDone {
			t.Fatal(r, err)
		}
	}
}

func TestWorkflowReplyRecovery(t *testing.T) {
	m, rt := automationTest(t)
	ctx := t.Context()
	if err := m.store.UpsertConversation(ctx, model.Conversation{ID: "x:c", NativeID: "c", Source: "x", Platform: model.PlatformSlack, Kind: model.KindP2P}); err != nil {
		t.Fatal(err)
	}
	rt.reply = func(sp agent.Spec) string { return "private summary\n```reply\r\nreply body\r\n```" }
	flow, err := m.SaveTemplate(ctx, "", store.TemplateSpec{Kind: store.Workflow, Name: "reply", DraftReply: true, Steps: []store.Step{{Agent: "dev", Instruction: "draft"}}})
	if err != nil {
		t.Fatal(err)
	}
	r, err := m.StartWorkflow(ctx, flow.ID, "", "x:c", "")
	if err != nil {
		t.Fatal(err)
	}
	task := waitStatus(t, m.store, r.Steps[0].TaskID, store.TaskIdle)
	if task.ConversationID != "" {
		t.Fatal("duplicate reply button on task")
	}
	m.tickAutomation(ctx, time.Now())
	r, err = m.store.WorkflowRun(ctx, r.ID)
	if err != nil || r.State != store.RunDraft || r.Reply != "reply body" {
		t.Fatal(r, err)
	}
	if _, err := m.BeginWorkflowReply(ctx, r.ID, r.Revision, "x:other", "edited"); err == nil {
		t.Fatal("redirected reply")
	}
	sending, err := m.BeginWorkflowReply(ctx, r.ID, r.Revision, "x:c", "edited")
	if err != nil || sending.State != store.RunSending {
		t.Fatal(sending, err)
	}
	restarted := New(m.store)
	if err := restarted.RecoverWorkflowReplies(ctx); err != nil {
		t.Fatal(err)
	}
	current, err := m.store.WorkflowRun(ctx, r.ID)
	if err != nil || current.State != store.RunUncertain || current.Reply != "edited" || current.Error == "" {
		t.Fatal(current, err)
	}
	if _, err := restarted.BeginWorkflowReply(ctx, r.ID, current.Revision, "x:c", "edited"); err == nil {
		t.Fatal("replayed unknown send")
	}
	if n, err := m.store.WaitingWorkflows(ctx); err != nil || n != 1 {
		t.Fatal(n, err)
	}
	if done, err := restarted.WorkflowAction(ctx, r.ID, "discard", current.Revision); err != nil || done.State != store.RunDone {
		t.Fatal(done, err)
	}
	for _, bad := range []string{"plain text", "```reply\none\n```\n```reply\ntwo\n```", "```reply\nnot closed"} {
		if replyDraft(bad) != "" {
			t.Fatal(bad)
		}
	}
}

func TestIncompleteWorkflowRoundCannotAdvance(t *testing.T) {
	m, rt := automationTest(t)
	ctx := t.Context()
	rt.reply = func(sp agent.Spec) string {
		if sp.SessionID != "" {
			return "lead summary"
		}
		return "```team-plan\n" + `{"subtasks":[{"agent":"secret","instruction":"check"}]}` + "\n```"
	}
	team, err := m.SaveTemplate(ctx, "", store.TemplateSpec{Name: "offline", Kind: store.Roster, Agent: "lead", Members: []string{"secret"}})
	if err != nil {
		t.Fatal(err)
	}
	flow, err := m.SaveTemplate(ctx, "", store.TemplateSpec{Name: "report", Kind: store.Workflow, Steps: []store.Step{
		{TeamID: team.ID, Instruction: "plan"}, {Agent: "dev", Instruction: "publish"},
	}})
	if err != nil {
		t.Fatal(err)
	}
	r, err := m.StartWorkflow(ctx, flow.ID, "", "", "")
	if err != nil {
		t.Fatal(err)
	}
	id := r.Steps[0].TaskID
	lead := waitPhase(t, m.store, id, store.PhasePlanReady)
	if err := m.StartTeamPlan(ctx, id, lead.Team.PlanID); err != nil {
		t.Fatal(err)
	}
	waitPhase(t, m.store, id, store.PhaseDone)
	m.tickAutomation(ctx, time.Now())
	got, err := m.store.WorkflowRun(ctx, r.ID)
	if err != nil || got.State != store.RunFailed || got.Current != 0 || got.Steps[1].TaskID != "" {
		t.Fatal(got, err)
	}
}

type blockingCrew struct{ *scriptRT }

func (b blockingCrew) Run(ctx context.Context, spec agent.Spec, emit func(agent.Event)) error {
	if !strings.Contains(spec.Prompt, "## 团队任务") {
		return b.scriptRT.Run(ctx, spec, emit)
	}
	select {
	case <-ctx.Done():
		return ctx.Err()
	case <-time.After(5 * time.Second):
		return context.DeadlineExceeded
	}
}

func TestCancelWorkflowStopsRunningChildren(t *testing.T) {
	m, rt := automationTest(t)
	ctx := t.Context()
	m.Wait()
	link, err := m.link("mac")
	if err != nil {
		t.Fatal(err)
	}
	link.(LocalLink).N.RegisterRuntime(blockingCrew{rt})
	rt.reply = func(spec agent.Spec) string {
		return "```team-plan\n" + `{"subtasks":[{"agent":"dev","instruction":"first"},{"agent":"dev","instruction":"second"}]}` + "\n```"
	}
	team, err := m.SaveTemplate(ctx, "", store.TemplateSpec{Kind: store.Roster, Name: "pair", Agent: "lead", Members: []string{"dev"}})
	if err != nil {
		t.Fatal(err)
	}
	flow, err := m.SaveTemplate(ctx, "", store.TemplateSpec{Kind: store.Workflow, Name: "dispatch", Steps: []store.Step{{TeamID: team.ID, Instruction: "plan"}, {Agent: "dev", Instruction: "next"}}})
	if err != nil {
		t.Fatal(err)
	}
	r, err := m.StartWorkflow(ctx, flow.ID, "", "", "")
	if err != nil {
		t.Fatal(err)
	}
	id := r.Steps[0].TaskID
	lead := waitPhase(t, m.store, id, store.PhasePlanReady)
	if err := m.StartTeamPlan(ctx, id, lead.Team.PlanID); err != nil {
		t.Fatal(err)
	}
	kids, err := m.store.ChildTasks(ctx, id)
	if err != nil || len(kids) != 2 {
		t.Fatal(kids, err)
	}
	for _, kid := range kids {
		waitStatus(t, m.store, kid.ID, store.TaskRunning)
	}
	stopped, err := m.WorkflowAction(ctx, r.ID, "cancel", r.Revision)
	if err != nil || stopped.State != store.RunCancelled || stopped.Error != "" {
		t.Fatal(stopped, err)
	}
	for _, kid := range kids {
		waitStatus(t, m.store, kid.ID, store.TaskCanceled)
	}
	m.Wait()
	m.reconcileTeams()
	m.tickAutomation(ctx, time.Now())
	waitPhase(t, m.store, id, store.PhaseStopped)
	if len(rt.prompts(id)) != 1 {
		t.Fatal("summarized cancelled team")
	}
	current, err := m.store.WorkflowRun(ctx, r.ID)
	if err != nil || current.State != store.RunCancelled || current.Steps[1].TaskID != "" {
		t.Fatal(current, err)
	}
}
