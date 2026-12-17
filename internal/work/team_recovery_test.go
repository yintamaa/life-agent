package work

import (
	"fmt"
	"testing"
	"time"

	"github.com/yintamaa/life-agent/internal/node"
	"github.com/yintamaa/life-agent/internal/store"
)

func TestTeamRestartAfterLeadCommitBeforeDispatch(t *testing.T) {
	m, rt := automationTest(t)
	m.Wait()
	ctx := t.Context()
	for _, tc := range []struct{ id, phase, result string }{
		{"ready", store.PhasePlanning, "```team-plan\n" + `{"subtasks":[{"agent":"dev","instruction":"verify"}]}` + "\n```"},
		{"finished", store.PhaseSummarizing, "final report"},
	} {
		lead := store.Task{ID: tc.id, Node: "mac", Agent: "lead", Status: store.TaskRunning, Team: &store.Team{Role: store.TeamLead, Phase: tc.phase, MaxRounds: 3}}
		if err := m.store.CreateTask(ctx, lead); err != nil {
			t.Fatal(err)
		}
		if applied, err := m.store.CommitReceipt(ctx, store.TaskReceipt{
			TaskID: tc.id, Type: node.EvState, At: time.Now(), EndTurn: true,
			Patch: &store.TaskPatch{Status: ptr(store.TaskIdle), Result: &tc.result},
		}); err != nil || !applied {
			t.Fatal(applied, err)
		}
	}
	// Reproduce a restart by withholding afterTurn after SQLite committed.
	// The UI's active task limit must not affect the recovery scan.
	for i := range 510 {
		if err := m.store.CreateTask(ctx, store.Task{ID: fmt.Sprintf("ordinary-%d", i), Status: store.TaskIdle}); err != nil {
			t.Fatal(err)
		}
	}
	m.reconcileTeams()
	ready := waitPhase(t, m.store, "ready", store.PhasePlanReady)
	final := waitPhase(t, m.store, "finished", store.PhaseDone)
	if ready.Team.PlanID == "" || ready.Team.PendingOutcome || final.Result != "final report" || final.Team.PendingOutcome {
		t.Fatal(ready, final)
	}
	m.afterTurn("ready")
	m.afterTurn("finished")
	m.reconcileTeams()
	if got, err := m.store.GetTask(ctx, "ready"); err != nil || got.Team.PlanID != ready.Team.PlanID {
		t.Fatal(got, err)
	}
	if children, err := m.store.ChildTasks(ctx, "ready"); err != nil || len(children) != 0 {
		t.Fatal(children, err)
	}
	if len(rt.prompts("ready"))+len(rt.prompts("finished")) != 0 {
		t.Fatal("replayed completed turns")
	}
}

func TestRecoverStandaloneTeamDoesNotRestartMissingSummary(t *testing.T) {
	m, rt := automationTest(t)
	m.Wait()
	ctx := t.Context()
	for _, task := range []store.Task{
		{ID: "lead", Status: store.TaskRunning, Node: "mac", Team: &store.Team{Role: store.TeamLead, Phase: store.PhaseSummarizing}},
		{ID: "child", Status: store.TaskQueued, Node: "mac", Team: &store.Team{Role: store.TeamSub}},
		{ID: "alive", Status: store.TaskRunning, Node: "remote", Team: &store.Team{Role: store.TeamSub}},
		{ID: "plain", Status: store.TaskRunning, Node: "mac"},
	} {
		if err := m.store.CreateTask(ctx, task); err != nil {
			t.Fatal(err)
		}
	}
	if err := m.RecoverLocalAutomation(ctx, "mac"); err != nil {
		t.Fatal(err)
	}
	m.reconcileTeams()
	m.reconcileTeams()
	for id, status := range map[string]string{"child": store.TaskFailed, "lead": store.TaskFailed, "alive": store.TaskRunning, "plain": store.TaskRunning} {
		got, err := m.store.GetTask(ctx, id)
		if err != nil || got.Status != status {
			t.Fatal(id, got, err)
		}
		if id == "lead" && (got.Team.Phase != store.PhaseSummaryPending || got.Team.PendingOutcome) {
			t.Fatal(got.Team)
		}
	}
	if len(rt.prompts("lead")) != 0 {
		t.Fatal("reissued interrupted summary")
	}
}
