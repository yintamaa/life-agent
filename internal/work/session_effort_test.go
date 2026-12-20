package work

import (
	"github.com/yintamaa/life-agent/internal/store"
	"github.com/yintamaa/life-agent/pkg/agent"
	"testing"
)

func TestSessionEffortSurvivesFollowUpAndClear(t *testing.T) {
	m, st, rt := assistantRig(t, func(agent.Spec) string { return "answer" })
	ctx := t.Context()
	if _, err := m.Create(ctx, CreateReq{Agent: "dev", Instruction: "reject", Effort: "bogus"}); err == nil {
		t.Fatal("invalid level dispatched")
	}
	task, err := m.Create(ctx, CreateReq{Agent: "dev", Instruction: "first", Effort: "high"})
	if err != nil {
		t.Fatal(err)
	}
	wait := func(level string) {
		t.Helper()
		waitFor(t, "idle task", func() bool { v, err := st.GetTask(ctx, task.ID); return err == nil && v.Status == store.TaskIdle })
		v, err := st.GetTask(ctx, task.ID)
		if err != nil || v.Effort != level {
			t.Fatalf("stored effort %q, %v", v.Effort, err)
		}
	}
	wait("high")
	if err := m.ContinueWithEffort(ctx, task.ID, "bad", ptr("ultra")); err == nil {
		t.Fatal("Claude should not receive Codex-only level")
	}
	wait("high")
	if err := m.Continue(ctx, task.ID, "legacy"); err != nil {
		t.Fatal(err)
	}
	wait("high")
	for _, level := range []string{"low", ""} {
		if err := m.ContinueWithEffort(ctx, task.ID, "next", &level); err != nil {
			t.Fatal(err)
		}
		wait(level)
	}
	rt.mu.Lock()
	defer rt.mu.Unlock()
	if len(rt.specs) != 4 {
		t.Fatalf("got %d turns", len(rt.specs))
	}
	for i, want := range []string{"high", "high", "low", ""} {
		sp := rt.specs[i]
		if sp.Effort != want || sp.TaskID != task.ID || i > 0 && sp.SessionID == "" {
			t.Fatalf("turn %d: effort %q, continued %t", i, sp.Effort, sp.SessionID != "")
		}
	}
}
