package work

import (
	"github.com/yintamaa/life-agent/internal/node"
	"github.com/yintamaa/life-agent/internal/store"
	"github.com/yintamaa/life-agent/internal/triage"
	"github.com/yintamaa/life-agent/pkg/agent"
	model "github.com/yintamaa/life-agent/pkg/channel"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"
)

func automationTest(t *testing.T) (*Manager, *scriptRT) {
	t.Helper()
	tri, _ := triage.New(triage.Config{})
	s, err := store.Open(filepath.Join(t.TempDir(), "hub.db"), tri)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { s.Close() })
	m := New(s)
	t.Cleanup(m.Wait)
	m.Presets = []Preset{
		{Name: "lead", Node: "mac", Workspace: "repo", Runtime: "claude-code"},
		{Name: "dev", Node: "mac", Workspace: "repo", Runtime: "claude-code"},
		{Name: "secret", Node: "offline", Workspace: "x", Runtime: "claude-code", Instructions: "private instructions"},
	}
	rt := &scriptRT{reply: func(spec agent.Spec) string { return "report\n" + spec.TaskID }}
	n, err := node.New(node.Config{Name: "mac", DataDir: t.TempDir(), Workspaces: []node.Workspace{{Name: "repo", Path: t.TempDir()}}}, m, "/bin/true")
	if err != nil {
		t.Fatal(err)
	}
	n.RegisterRuntime(rt)
	m.Attach(LocalLink{N: n})
	return m, rt
}

func TestResidentSchedule(t *testing.T) {
	m, rt := automationTest(t)
	ctx := t.Context()
	spec := store.TemplateSpec{Kind: store.Resident, Name: "daily", Agent: "dev", IntervalMinutes: 5, Prompt: "scheduled"}
	d, err := m.SaveTemplate(ctx, "", spec)
	if err != nil {
		t.Fatal(err)
	}
	first, err := m.Create(ctx, CreateReq{ResidentID: d.ID, Instruction: "first"})
	if err != nil {
		t.Fatal(err)
	}
	task := waitStatus(t, m.store, first.ID, store.TaskIdle)
	if task.Automatic || task.SessionID == "" {
		t.Fatal("no session")
	}
	var wg sync.WaitGroup
	for range 5 {
		wg.Go(func() { m.tickAutomation(ctx, d.NextAt.Add(time.Second)) })
	}
	wg.Wait()
	if !waitStatus(t, m.store, first.ID, store.TaskIdle).Automatic {
		t.Fatal("timer mislabeled as manual")
	}
	if got := rt.prompts(first.ID); len(got) != 2 || got[1] != "scheduled" {
		t.Fatal(got)
	}
	rt.mu.Lock()
	last := rt.specs[1]
	rt.mu.Unlock()
	if last.SessionID != task.SessionID {
		t.Fatal("session lost")
	}
	if _, err := m.SetSchedulePaused(ctx, d.ID, true); err != nil {
		t.Fatal(err)
	}
	m.tickAutomation(ctx, time.Now().Add(time.Hour))
	if got := rt.prompts(first.ID); len(got) != 2 {
		t.Fatal(got)
	}
	if _, err := m.Create(ctx, CreateReq{ResidentID: d.ID, Instruction: "manual"}); err != nil {
		t.Fatal(err)
	}
	if waitStatus(t, m.store, first.ID, store.TaskIdle).Automatic {
		t.Fatal("manual assignment mislabeled")
	}
	if err := m.Close(ctx, first.ID); err != nil {
		t.Fatal(err)
	}
	next, err := m.Create(ctx, CreateReq{ResidentID: d.ID, Instruction: "start fresh"})
	if err != nil || next.ID == first.ID {
		t.Fatalf("%+v %v", next, err)
	}
	waitStatus(t, m.store, next.ID, store.TaskIdle)
}

func TestRosterLimitsBothPlanAndDispatch(t *testing.T) {
	m, rt := automationTest(t)
	ctx := t.Context()
	rt.reply = func(sp agent.Spec) string { return planTwo }
	d, err := m.SaveTemplate(ctx, "", store.TemplateSpec{Kind: store.Roster, Name: "pair", Agent: "lead", Members: []string{"dev"}})
	if err != nil {
		t.Fatal(err)
	}
	lead, err := m.Create(ctx, CreateReq{TeamID: d.ID, Instruction: "plan", AutoStart: true})
	if err != nil {
		t.Fatal(err)
	}
	task := waitPhase(t, m.store, lead.ID, store.PhasePlanReady)
	if task.Automatic || task.Team.Name != "pair" || len(task.Team.Plan.Errors) != 2 {
		t.Fatalf("%+v", task.Team)
	}
	first := rt.prompts(lead.ID)[0]
	if strings.Contains(first, "private instructions") || !strings.Contains(first, "`dev`") {
		t.Fatal(first)
	}
	task.Team.Plan.Errors = nil
	task.Team.Plan.Subtasks = []store.PlanItem{{Agent: "secret", Instruction: "do"}}
	if err := m.setTeam(ctx, lead.ID, *task.Team); err != nil {
		t.Fatal(err)
	}
	if err := m.StartTeam(ctx, lead.ID); err == nil {
		t.Fatal("dispatched outside roster")
	}
	if kids, _ := m.store.ChildTasks(ctx, lead.ID); len(kids) != 0 {
		t.Fatal(kids)
	}
	task.Team.Plan.Subtasks = []store.PlanItem{{Agent: "dev", Instruction: "do"}}
	if err := m.setTeam(ctx, lead.ID, *task.Team); err != nil {
		t.Fatal(err)
	}
	if err := m.DeleteTemplate(ctx, d.ID); err != nil {
		t.Fatal(err)
	}
	rt.reply = func(sp agent.Spec) string { return "done" }
	if err := m.StartTeam(ctx, lead.ID); err != nil {
		t.Fatal(err)
	}
	waitPhase(t, m.store, lead.ID, store.PhaseDone)
	if kids, _ := m.store.ChildTasks(ctx, lead.ID); len(kids) != 1 || kids[0].Agent != "dev" {
		t.Fatal(kids)
	}
}

func TestWorkflowSnapshotAndResume(t *testing.T) {
	m, rt := automationTest(t)
	ctx := t.Context()
	d, err := m.SaveTemplate(ctx, "", store.TemplateSpec{Kind: store.Workflow, Name: "check", Steps: []store.Step{
		{Agent: "lead", Instruction: "research"}, {Agent: "dev", Instruction: "verify", Confirm: true},
	}})
	if err != nil {
		t.Fatal(err)
	}
	r, err := m.StartWorkflow(ctx, d.ID, "target", "", "key")
	if err != nil {
		t.Fatal(err)
	}
	first := r.Steps[0].TaskID
	waitStatus(t, m.store, first, store.TaskIdle)
	if err := m.Continue(ctx, first, "change"); err == nil {
		t.Fatal("mutated active step")
	}
	if err := m.DeleteTemplate(ctx, d.ID); err != nil {
		t.Fatal(err)
	}
	// Recreate the manager with no in-memory workflow state.
	m.Wait()
	other := New(m.store)
	other.Presets = m.Presets
	link, _ := m.link("mac")
	other.Attach(link)
	defer other.Wait()
	other.tickAutomation(ctx, time.Now())
	current, err := other.StartWorkflow(ctx, d.ID, "duplicate", "", "key")
	if err != nil || current.ID != r.ID || current.State != store.RunWaiting || current.Current != 1 || current.Steps[1].TaskID != "" {
		t.Fatalf("%+v %v", current, err)
	}
	if _, err := other.WorkflowAction(ctx, r.ID, "confirm", r.Revision); err == nil {
		t.Fatal("stale confirmation")
	}
	second, err := other.WorkflowAction(ctx, r.ID, "confirm", current.Revision)
	if err != nil {
		t.Fatal(err)
	}
	id := second.Steps[1].TaskID
	waitStatus(t, m.store, id, store.TaskIdle)
	prompts := rt.prompts(id)
	if len(prompts) != 1 || !strings.Contains(prompts[0], "report\n"+first) || !strings.Contains(prompts[0], "verify") {
		t.Fatal(prompts)
	}
	other.tickAutomation(ctx, time.Now())
	done, err := m.store.WorkflowRun(ctx, r.ID)
	if err != nil || done.State != store.RunDone || done.Current != 2 {
		t.Fatalf("%+v %v", done, err)
	}
}

func TestWorkflowFailureAndCancel(t *testing.T) {
	m, _ := automationTest(t)
	ctx := t.Context()
	spec := store.TemplateSpec{Kind: store.Workflow, Name: "offline", Steps: []store.Step{{Agent: "secret", Instruction: "offline"}, {Agent: "dev", Instruction: "next"}}}
	d, err := m.SaveTemplate(ctx, "", spec)
	if err != nil {
		t.Fatal(err)
	}
	r, err := m.StartWorkflow(ctx, d.ID, "", "", "")
	if err != nil || r.State != store.RunFailed || r.Error == "" {
		t.Fatalf("%+v %v", r, err)
	}
	m.Wait()
	m.Presets[2].Node, m.Presets[2].Workspace = "mac", "repo"
	r, err = m.WorkflowAction(ctx, r.ID, "retry", r.Revision)
	if err != nil || r.State != store.RunRunning {
		t.Fatalf("%+v %v", r, err)
	}
	waitStatus(t, m.store, r.Steps[0].TaskID, store.TaskIdle)
	if _, err := m.WorkflowAction(ctx, r.ID, "cancel", r.Revision); err != nil {
		t.Fatal(err)
	}
	m.tickAutomation(ctx, time.Now())
	r, err = m.store.WorkflowRun(ctx, r.ID)
	if err != nil || r.State != store.RunCancelled || r.Steps[1].TaskID != "" {
		t.Fatalf("%+v %v", r, err)
	}
}

func TestLocalRecoveryNeverReplaysOrTouchesRemote(t *testing.T) {
	m, rt := automationTest(t)
	ctx := t.Context()
	for _, nodeName := range []string{"mac", "remote"} {
		id := "interrupted-" + nodeName
		task := store.Task{ID: id, Status: store.TaskRunning, Node: nodeName, Agent: "dev", Runtime: "claude-code", Workspace: "repo"}
		if err := m.store.CreateTask(ctx, task); err != nil {
			t.Fatal(err)
		}
		run := store.WorkflowRun{ID: nodeName, State: store.RunRunning, Steps: []store.RunStep{{TaskID: id, Step: store.Step{Agent: "dev", Instruction: "first"}}}}
		if err := m.store.SaveRun(ctx, &run); err != nil {
			t.Fatal(err)
		}
	}
	if err := m.RecoverLocalAutomation(ctx, "mac"); err != nil {
		t.Fatal(err)
	}
	m.tickAutomation(ctx, time.Now())
	local, _ := m.store.WorkflowRun(ctx, "mac")
	remote, _ := m.store.WorkflowRun(ctx, "remote")
	if local.State != store.RunFailed || remote.State != store.RunRunning || len(rt.prompts("interrupted-mac")) != 0 {
		t.Fatalf("%+v %+v", local, remote)
	}
}

func TestWorkflowEmptyReservationReconcilesOnce(t *testing.T) {
	m, rt := automationTest(t)
	ctx := t.Context()
	r := store.WorkflowRun{ID: "reserve", State: store.RunRunning, Steps: []store.RunStep{{TaskID: "reserved-id", Step: store.Step{Agent: "dev", Instruction: "first"}}}}
	if err := m.store.SaveRun(ctx, &r); err != nil {
		t.Fatal(err)
	}
	var wg sync.WaitGroup
	for range 5 {
		wg.Go(func() { m.tickAutomation(ctx, time.Now()) })
	}
	wg.Wait()
	waitStatus(t, m.store, "reserved-id", store.TaskIdle)
	m.tickAutomation(ctx, time.Now())
	r, err := m.store.WorkflowRun(ctx, r.ID)
	if err != nil || r.State != store.RunDone || len(rt.prompts("reserved-id")) != 1 {
		t.Fatalf("%+v %v", r, err)
	}
}

func TestResidentReplyFollowsCurrentSource(t *testing.T) {
	ctx := t.Context()
	m, rt := automationTest(t)
	d, err := m.SaveTemplate(ctx, "", store.TemplateSpec{Kind: store.Resident, Name: "IM", Agent: "dev"})
	if err != nil {
		t.Fatal(err)
	}
	var id string
	for _, src := range []string{"qq", "slack", ""} {
		convID := ""
		if src != "" {
			convID = src + ":room"
			if err := m.store.UpsertConversation(ctx, model.Conversation{ID: convID, Source: src, NativeID: "room", Platform: src, Kind: model.KindGroup, Title: src}); err != nil {
				t.Fatal(err)
			}
		}
		task, err := m.Create(ctx, CreateReq{Instruction: "help", ConversationID: convID, ResidentID: d.ID})
		if err != nil {
			t.Fatal(err)
		}
		if id != "" && task.ID != id {
			t.Fatal("session changed")
		}
		id = task.ID
		current := waitStatus(t, m.store, id, store.TaskIdle)
		if current.ConversationID != convID {
			t.Fatalf("reply target %q, want %q", current.ConversationID, convID)
		}
	}
	if prompts := rt.prompts(id); len(prompts) != 3 || !strings.Contains(prompts[1], "Slack") || prompts[2] != "help" {
		t.Fatal(prompts)
	}
}

func TestResidentFailurePausesScheduleAndCanResume(t *testing.T) {
	m, rt := automationTest(t)
	ctx := t.Context()
	t1, err := m.SaveTemplate(ctx, "", store.TemplateSpec{Kind: store.Resident, Agent: "dev", Name: "timer", Prompt: "tick", IntervalMinutes: 5})
	if err != nil {
		t.Fatal(err)
	}
	first, err := m.Create(ctx, CreateReq{ResidentID: t1.ID, Instruction: "first"})
	if err != nil {
		t.Fatal(err)
	}
	waitStatus(t, m.store, first.ID, store.TaskIdle)
	if err := m.store.UpdateTask(ctx, first.ID, store.TaskPatch{Status: ptr(store.TaskFailed)}); err != nil {
		t.Fatal(err)
	}
	m.tickAutomation(ctx, t1.NextAt.Add(time.Hour))
	paused, err := m.store.Template(ctx, t1.ID)
	if err != nil || !paused.Paused || paused.NextAt != nil || len(rt.prompts(first.ID)) != 1 {
		t.Fatalf("%+v %v", paused, err)
	}
	resumed, err := m.SetSchedulePaused(ctx, t1.ID, false)
	if err != nil {
		t.Fatal(err)
	}
	m.tickAutomation(ctx, *resumed.NextAt)
	waitStatus(t, m.store, first.ID, store.TaskIdle)
	if len(rt.prompts(first.ID)) != 2 {
		t.Fatal("manual resume ignored")
	}
}

func TestPersonalCommandReviewReplyAndStop(t *testing.T) {
	m, rt := automationTest(t)
	ctx := t.Context()
	rt.reply = func(agent.Spec) string { return "audit\n```reply\n已核实\n```" }
	conv := model.Conversation{ID: "feishu:test", NativeID: "test", Source: "feishu", Platform: model.PlatformFeishu, Title: "静态测试", Kind: model.KindGroup}
	if err := m.store.UpsertConversation(ctx, conv); err != nil {
		t.Fatal(err)
	}
	command := model.Message{ID: "feishu:cmd", Source: conv.Source, ConversationID: conv.ID, SenderID: "owner", IsSelf: true, Type: model.TypeText, SentAt: time.Now(), Text: "/ai 总结", Command: &model.OwnerCommand{Agent: "dev", Request: "总结", ParentID: "feishu:ref", Quote: "引用资料"}}
	ingest := func(msg model.Message) {
		t.Helper()
		if err := m.store.IngestMessages(ctx, []model.Message{msg}); err != nil {
			t.Fatal(err)
		}
	}
	ingest(command)
	ingest(command)
	runs, err := m.store.WorkflowRuns(ctx, false)
	if err != nil || len(runs) != 1 || runs[0].State != store.RunWaiting {
		t.Fatal(err, runs)
	}
	r := runs[0]
	r, err = m.WorkflowAction(ctx, r.ID, "confirm", r.Revision)
	if err != nil {
		t.Fatal(err)
	}
	waitStatus(t, m.store, r.Steps[0].TaskID, store.TaskIdle)
	m.tickAutomation(ctx, time.Now())
	prompts := rt.prompts(r.Steps[0].TaskID)
	if len(prompts) != 1 || !strings.Contains(prompts[0], "引用资料") || !strings.Contains(prompts[0], "本次目标：总结") {
		t.Fatal(prompts)
	}
	r, err = m.store.WorkflowRun(ctx, r.ID)
	if err != nil || r.State != store.RunDraft || r.Reply != "已核实\n\n"+model.AIReplySuffix {
		t.Fatal(err, r)
	}
	stop := command
	stop.ID, stop.SenderID, stop.Text, stop.Command = "feishu:bad", "another", "/stop", &model.OwnerCommand{Stop: true, ParentID: command.ID}
	ingest(stop)
	if stops, err := m.store.OwnerStops(ctx); err != nil || len(stops) > 0 {
		t.Fatal("wrong owner", err)
	}
	stop.ID, stop.SenderID = "feishu:stop", "owner"
	ingest(stop)
	if _, err = m.BeginWorkflowReply(ctx, r.ID, r.Revision, conv.ID, "unexpected"); err == nil {
		t.Fatal("stop lost before scheduler tick")
	}
	m.tickAutomation(ctx, time.Now())
	r, err = m.store.WorkflowRun(ctx, r.ID)
	if err != nil || r.State != store.RunDone {
		t.Fatal(err, r)
	}
	if _, err = m.BeginWorkflowReply(ctx, r.ID, r.Revision, conv.ID, "unexpected"); err == nil {
		t.Fatal("stopped run sent")
	}
}
