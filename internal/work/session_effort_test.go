package work

import (
	"os"
	"path/filepath"
	"testing"

	"github.com/yintamaa/life-agent/internal/node"
	"github.com/yintamaa/life-agent/internal/store"
	"github.com/yintamaa/life-agent/pkg/agent"
	"github.com/yintamaa/life-agent/pkg/reasoning"
)

func TestCodexResetSendsConcreteDefaultAndStoresNoOverride(t *testing.T) {
	ctx := t.Context()
	m, st, rt := assistantRig(t, func(agent.Spec) string { return "answer" })
	path := filepath.Join(t.TempDir(), "codex")
	script := `#!/bin/sh
test "$1" = app-server || exit 1
while read -r line; do
 case "$line" in
 *initialized*) ;;
 *initialize*) echo '{"id":1,"result":{}}' ;;
 *model/list*) echo '{"id":2,"result":{"data":[{"model":"sample","supportedReasoningEfforts":[{"reasoningEffort":"low"},{"reasoningEffort":"high"}]}]}}' ;;
 *config/read*) echo '{"id":3,"result":{"config":{"model":"sample","model_reasoning_effort":"high"}}}' ;;
 esac
done`
	if err := os.WriteFile(path, []byte(script), 0700); err != nil {
		t.Fatal(err)
	}
	executor, err := node.New(node.Config{Name: "reset", DataDir: t.TempDir(), Codex: node.RuntimeConfig{Path: path},
		Workspaces: []node.Workspace{{Name: "repo", Path: t.TempDir()}}}, m, "/bin/true")
	if err != nil {
		t.Fatal(err)
	}
	executor.RegisterRuntime(&codexMain{rt})
	m.Attach(LocalLink{N: executor})
	for _, model := range []string{"", "unknown"} {
		task, err := m.Create(ctx, CreateReq{Node: "reset", Workspace: "repo", Runtime: "codex", Model: model, Instruction: "start", Effort: "low"})
		if err != nil {
			t.Fatal(err)
		}
		wait := func() {
			waitFor(t, "idle Codex", func() bool {
				v, err := st.GetTask(ctx, task.ID)
				return err == nil && v.Status == store.TaskIdle && v.SessionID != ""
			})
		}
		wait()
		err = m.ContinueWithEffort(ctx, task.ID, "reset", ptr(""))
		if model == "unknown" {
			saved, readErr := st.GetTask(ctx, task.ID)
			if err == nil || readErr != nil || saved.Effort != "low" || len(rt.prompts(task.ID)) != 1 {
				t.Fatal("reset with no verified default must not dispatch or clear the saved setting")
			}
			continue
		}
		if err != nil {
			t.Fatal(err)
		}
		wait()
		saved, err := st.GetTask(ctx, task.ID)
		if err != nil || saved.Effort != "" {
			t.Fatal("default must not become a permanent explicit override")
		}
		rt.mu.Lock()
		turn := rt.specs[len(rt.specs)-1]
		rt.mu.Unlock()
		if turn.Effort != "high" || turn.SessionID != saved.SessionID {
			t.Fatal("resume did not receive the configured default in the original session")
		}
	}
	// A removed preference needs the same native reset even if an old
	// client doesn't send an effort field on the next message.
	m.SetReasoning(reasoning.Defaults{"codex": "low"})
	following, err := m.Create(ctx, CreateReq{Node: "reset", Workspace: "repo", Runtime: "codex", Instruction: "follow"})
	if err != nil {
		t.Fatal(err)
	}
	before := waitStatus(t, st, following.ID, store.TaskIdle)
	if before.WorkspaceEffort != "low" || before.Effort != "" {
		t.Fatal("workspace default stored as a session choice")
	}
	m.SetReasoning(nil)
	if err = m.Continue(ctx, following.ID, "after reset"); err != nil {
		t.Fatal(err)
	}
	after := waitStatus(t, st, following.ID, store.TaskIdle)
	if after.SessionID != before.SessionID || after.WorkspaceEffort != "" || after.Effort != "" {
		t.Fatal("workspace reset left a sticky override")
	}
	checkEfforts(t, rt, following.ID, "low", "high")
	m.SetReasoning(reasoning.Defaults{"codex": "max"})
	unsupported, err := m.Create(ctx, CreateReq{Node: "reset", Workspace: "repo", Runtime: "codex", Instruction: "unsupported"})
	if err != nil {
		t.Fatal(err)
	}
	waitStatus(t, st, unsupported.ID, store.TaskIdle)
	checkEfforts(t, rt, unsupported.ID, "")
	catalog, err := m.modelCatalog(ctx, Preset{Node: "reset", Workspace: "repo", Runtime: "codex", Model: "different"})
	if err != nil || catalog.Effort != "" || catalog.Default != "different" {
		t.Fatal("CLI default leaked to a different preset", err, catalog)
	}

}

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
