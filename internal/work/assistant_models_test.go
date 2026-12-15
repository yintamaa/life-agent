package work

import (
	"context"
	"errors"
	"strings"
	"testing"

	"github.com/yintamaa/life-agent/internal/agent"
	"github.com/yintamaa/life-agent/internal/store"
)

// Fail the first dispatch while two differently configured messages queue.
type flakyMain struct {
	*scriptRT
	release chan struct{}
}

func (f *flakyMain) Run(ctx context.Context, sp agent.Spec, emit func(agent.Event)) error {
	f.mu.Lock()
	first := len(f.specs) == 0
	if first {
		f.specs = append(f.specs, sp)
	}
	f.mu.Unlock()
	if first {
		<-f.release
		return errors.New("test interruption")
	}
	return f.scriptRT.Run(ctx, sp, emit)
}

func TestMainModelQueueAndHandoff(t *testing.T) {
	ctx := t.Context()
	m, st, rt := assistantRig(t, func(sp agent.Spec) string { return "answer" })
	m.Presets[0].Model = "preset"
	release := make(chan struct{})
	l, _ := m.link("mac")
	l.(LocalLink).N.RegisterRuntime(&flakyMain{rt, release})
	first := store.ModelChoice{Model: "opus", Effort: "high"}
	second := store.ModelChoice{Model: "sonnet", Effort: "low"}
	main, err := m.AskWithModel(ctx, "first-message", &first, "claude-code")
	if err != nil {
		t.Fatal(err)
	}
	promptsOf(t, rt, main.ID, 1)
	if _, err = m.AskWithModel(ctx, "second-message", &second, "claude-code"); err != nil {
		t.Fatal(err)
	}
	if _, err = m.Ask(ctx, "also-second"); err != nil {
		t.Fatal(err)
	}
	if _, err = m.AskWithModel(ctx, "third-message", &first, "claude-code"); err != nil {
		t.Fatal(err)
	}
	queued, _ := st.GetTask(ctx, main.ID)
	if queued.Team.Selection != first || len(queued.Team.InboxModels) != 3 || queued.Team.InboxModels[1] != second {
		t.Fatal("queue overwrote settings")
	}
	close(release)
	waitIdle := func(id string, turns int) {
		waitFor(t, "main idle", func() bool {
			task, e := st.GetTask(ctx, id)
			return e == nil && !mainBusy(task) && task.Team.Turns == turns && len(task.Team.Inbox) == 0
		})
	}
	waitIdle(main.ID, 3)
	next, err := m.Handoff(ctx)
	if err != nil {
		t.Fatal(err)
	}
	waitIdle(next.ID, 1)
	if _, err = m.AskWithModel(ctx, "reset", &store.ModelChoice{}, "claude-code"); err != nil {
		t.Fatal(err)
	}
	waitIdle(next.ID, 2)
	rt.mu.Lock()
	defer rt.mu.Unlock()
	expected := []store.ModelChoice{first, first, second, first, first, {Model: "preset"}}
	if len(rt.specs) != len(expected) {
		t.Fatalf("got %d specs", len(rt.specs))
	}
	for i, s := range rt.specs {
		if !s.ReadOnly || s.Model != expected[i].Model || s.Effort != expected[i].Effort {
			t.Errorf("turn %d: %q %q", i, s.Model, s.Effort)
		}
	}
	if strings.Contains(rt.specs[1].Prompt, "second-message") || !strings.Contains(rt.specs[2].Prompt, "also-second") || strings.Contains(rt.specs[2].Prompt, "third-message") || rt.specs[2].SessionID == "" {
		t.Fatal("incorrect batching or lost session")
	}
}

func TestMainModelValidation(t *testing.T) {
	m, _, _ := assistantRig(t, func(agent.Spec) string { return "" })
	for _, c := range []store.ModelChoice{{Model: "--config"}, {Model: "a\nb"}, {Effort: "ultra"}, {Effort: "invalid"}} {
		if _, err := m.AskWithModel(t.Context(), "ask", &c, "claude-code"); err == nil {
			t.Fatalf("accepted %+v", c)
		}
	}
	if _, err := m.AskWithModel(t.Context(), "ask", &store.ModelChoice{}, "codex"); err == nil {
		t.Fatal("stale runtime accepted")
	}
	if _, ok := m.Main(t.Context()); ok {
		t.Fatal("invalid request created task")
	}
	legacy := store.Team{Inbox: []string{"old", "messages"}}
	normalizeModels(&legacy)
	if len(legacy.InboxModels) != 2 || NextChoice(&legacy) != (store.ModelChoice{}) {
		t.Fatal("legacy queue changed")
	}
}
