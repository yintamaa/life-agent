package work

import (
	"strings"
	"testing"
	"time"

	"github.com/yintamaa/life-agent/internal/agent"
	"github.com/yintamaa/life-agent/internal/model"
	"github.com/yintamaa/life-agent/internal/store"
)

func TestResidentIsolationNotesAndReset(t *testing.T) {
	m, rt := automationTest(t)
	ctx := t.Context()
	for _, name := range []string{"slack", "qq"} {
		if err := m.store.UpsertConversation(ctx, model.Conversation{ID: name + ":room", Source: name, NativeID: "room", Platform: name, Kind: model.KindGroup, Title: name}); err != nil {
			t.Fatal(err)
		}
	}
	spec := store.TemplateSpec{Kind: store.Resident, Name: "review", Agent: "dev", Notes: "private instructions", SingleConversation: true, Prompt: "probe", IntervalMinutes: 5}
	tpl, err := m.SaveTemplate(ctx, "", spec)
	if err != nil {
		t.Fatal(err)
	}
	assign := func(id string) (store.Task, error) {
		return m.Create(ctx, CreateReq{ResidentID: tpl.ID, Instruction: "read", ConversationID: id})
	}
	first, err := assign("")
	if err != nil {
		t.Fatal(err)
	}
	waitStatus(t, m.store, first.ID, store.TaskIdle)
	if first.Instruction != "read" || !strings.Contains(rt.prompts(first.ID)[0], "private instructions") {
		t.Fatal(first)
	}
	if _, err := assign("missing"); err == nil {
		t.Fatal("invalid chat accepted")
	}
	if _, err := assign("slack:room"); err != nil {
		t.Fatal(err)
	}
	waitStatus(t, m.store, first.ID, store.TaskIdle)
	spec.Notes = "new notes"
	if _, err := m.SaveTemplate(ctx, tpl.ID, spec); err != nil {
		t.Fatal(err)
	}
	m.tickAutomation(ctx, *tpl.NextAt)
	after := waitStatus(t, m.store, first.ID, store.TaskIdle)
	if after.ConversationID != "" {
		t.Fatal("timer retained reply target")
	}
	if _, err := assign("qq:room"); err == nil {
		t.Fatal("cross-source continuation")
	}
	if err := m.Continue(ctx, first.ID, "next"); err != nil {
		t.Fatal(err)
	}
	waitStatus(t, m.store, first.ID, store.TaskIdle)
	prompts := rt.prompts(first.ID)
	if len(prompts) != 4 || !strings.Contains(prompts[2], "new notes") || !strings.Contains(prompts[3], "new notes") || strings.Contains(prompts[3], "private instructions") {
		t.Fatal(prompts)
	}
	views, err := m.store.TemplateViews(ctx)
	if err != nil || len(views) != 1 || views[0].BoundConversationID != "slack:room" || views[0].Usage.BoundTitle != "slack" || views[0].Usage.Results != 4 || views[0].Usage.Priced != 0 {
		t.Fatal(views, err)
	}
	spec.SingleConversation = false
	if _, err := m.SaveTemplate(ctx, tpl.ID, spec); err == nil {
		t.Fatal("changed isolation of an existing session")
	}
	for _, status := range []string{store.TaskQueued, store.TaskWaiting, store.TaskRunning, store.TaskIdle} {
		if err := m.store.UpdateTask(ctx, first.ID, store.TaskPatch{Status: &status}); err != nil {
			t.Fatal(err)
		}
		next, err := m.ResetResident(ctx, tpl.ID, first.ID)
		if status == store.TaskIdle {
			if err != nil || next.TaskID != "" || next.BoundConversationID != "" || next.Notes != "new notes" || !next.Paused || next.NextAt != nil {
				t.Fatal(next, err)
			}
		} else if err == nil {
			t.Fatal("reset busy resident", status)
		}
	}
	second, err := assign("qq:room")
	if err != nil || first.ID == second.ID {
		t.Fatal(second, err)
	}
	waitStatus(t, m.store, second.ID, store.TaskIdle)
	if _, err := m.ResetResident(ctx, tpl.ID, first.ID); err == nil {
		t.Fatal("stale reset")
	}
	if old, err := m.store.GetTask(ctx, first.ID); err != nil || old.Result == "" {
		t.Fatal(old, err)
	}
}

func TestResidentReportedSpend(t *testing.T) {
	m, rt := automationTest(t)
	ctx := t.Context()
	spec := store.TemplateSpec{Kind: store.Resident, Name: "meter", Agent: "dev", CostLimitUSD: .3, IntervalMinutes: 5, Prompt: "observe"}
	tpl, err := m.SaveTemplate(ctx, "", spec)
	if err != nil {
		t.Fatal(err)
	}
	first, err := m.Create(ctx, CreateReq{ResidentID: tpl.ID, Instruction: "first"})
	if err != nil {
		t.Fatal(err)
	}
	waitStatus(t, m.store, first.ID, store.TaskIdle)
	for _, cost := range []float64{.1, .2} {
		if err := m.SessionEvent(ctx, first.ID, agent.Event{Type: agent.EvResult, Text: "result", At: time.Now(), CostUSD: cost}); err != nil {
			t.Fatal(err)
		}
	}
	if err := m.Continue(ctx, first.ID, "next"); err == nil {
		t.Fatal("task bypassed limit")
	}
	if _, err := m.Create(ctx, CreateReq{ResidentID: tpl.ID, Instruction: "next"}); err == nil {
		t.Fatal("manual assignment bypassed limit")
	}
	m.tickAutomation(ctx, *tpl.NextAt)
	views, err := m.store.TemplateViews(ctx)
	if err != nil || len(views) != 1 || !views[0].Paused || views[0].LastError == "" || len(rt.prompts(first.ID)) != 1 {
		t.Fatal(views, err)
	}
	if stats := views[0].Usage; stats.Priced != 2 || stats.Results != 3 || stats.CostUSD < .2999 || stats.CostUSD > .3001 {
		t.Fatal(stats)
	}
	spec.CostLimitUSD = 1
	if _, err := m.SaveTemplate(ctx, tpl.ID, spec); err != nil {
		t.Fatal(err)
	}
	if err := m.Continue(ctx, first.ID, "next"); err != nil {
		t.Fatal(err)
	}
	waitStatus(t, m.store, first.ID, store.TaskIdle)
}

func TestResidentOptionValidation(t *testing.T) {
	m, _ := automationTest(t)
	for _, bad := range []store.TemplateSpec{
		{Kind: store.Resident, Name: "bad", Agent: "dev", Notes: strings.Repeat("超", 4001)},
		{Kind: store.Resident, Name: "bad", Agent: "dev", CostLimitUSD: -1},
		{Kind: store.Workflow, Name: "bad", Steps: []store.Step{{Agent: "dev", Instruction: "yes"}}, SingleConversation: true},
		{Kind: store.Roster, Name: "bad", Agent: "dev", Members: []string{"dev"}, Notes: "wrong"},
	} {
		if _, err := m.SaveTemplate(t.Context(), "", bad); err == nil {
			t.Fatal("invalid resident options")
		}
	}
}

func TestResidentRejectedAssignmentDoesNotBind(t *testing.T) {
	m, rt := automationTest(t)
	ctx := t.Context()
	tpl, err := m.SaveTemplate(ctx, "", store.TemplateSpec{Kind: store.Resident, Name: "limited", Agent: "dev", SingleConversation: true, CostLimitUSD: 0.2})
	if err != nil {
		t.Fatal(err)
	}
	task, err := m.Create(ctx, CreateReq{ResidentID: tpl.ID, Instruction: "manual"})
	if err != nil {
		t.Fatal(err)
	}
	waitStatus(t, m.store, task.ID, store.TaskIdle)
	if err := m.store.UpsertConversation(ctx, model.Conversation{ID: "slack:room", Source: "slack", NativeID: "room", Platform: "slack", Kind: model.KindGroup, Title: "room"}); err != nil {
		t.Fatal(err)
	}
	if err := m.SessionEvent(ctx, task.ID, agent.Event{Type: agent.EvResult, Text: "report", At: time.Now(), CostUSD: .2}); err != nil {
		t.Fatal(err)
	}
	if _, err := m.Create(ctx, CreateReq{ResidentID: tpl.ID, Instruction: "chat", ConversationID: "slack:room"}); err == nil || !strings.Contains(err.Error(), "阈值") {
		t.Fatal(err)
	}
	current, err := m.store.Template(ctx, tpl.ID)
	if err != nil || current.BoundConversationID != "" || len(rt.prompts(task.ID)) != 1 {
		t.Fatal(current, err)
	}
	m.Wait()
	m.Presets[1].Workspace = "changed"
	if err := m.Continue(ctx, task.ID, "bypass"); err == nil || !strings.Contains(err.Error(), "预设环境") {
		t.Fatal(err)
	}
}
