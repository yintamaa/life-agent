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
		if s.ReadOnly || s.Model != expected[i].Model || s.Effort != expected[i].Effort {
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

type codexMain struct{ *scriptRT }

func (*codexMain) Name() string { return "codex" }
func (r *codexMain) Run(ctx context.Context, sp agent.Spec, emit func(agent.Event)) error {
	return r.scriptRT.Run(ctx, sp, func(ev agent.Event) {
		if ev.Type == agent.EvSession {
			ev.SessionID = "codex-id"
		}
		emit(ev)
	})
}

func TestMainRuntimeSwitch(t *testing.T) {
	ctx := t.Context()
	m, st, claude := assistantRig(t, func(agent.Spec) string { return "claude answer" })
	m.Presets[0].Model = "opus"
	release := make(chan struct{})
	defer func() {
		select {
		case <-release:
		default:
			close(release)
		}
	}()
	codex := &codexMain{&scriptRT{reply: func(agent.Spec) string {
		<-release
		return "codex answer\n```xiaoci\n[]\n```"
	}}}
	l, _ := m.link("mac")
	l.(LocalLink).N.RegisterRuntime(codex)
	if active, options := m.RuntimeOptions(ctx); active != "claude-code" || strings.Join(options, ",") != "codex,claude-code" {
		t.Fatalf("unexpected options %q %v", active, options)
	}
	if _, err := m.AskWithRuntime(ctx, "oops", nil, "agy", ""); err == nil {
		t.Fatal("unsupported runtime accepted")
	}
	first := store.ModelChoice{Model: "test-gpt"}
	main, err := m.AskWithRuntime(ctx, "first question", &first, "codex", "")
	if err != nil {
		t.Fatal(err)
	}
	wait := func(n int) {
		waitFor(t, "idle", func() bool {
			task, err := st.GetTask(ctx, main.ID)
			return err == nil && !mainBusy(task) && task.Team.Turns == n
		})
	}
	promptsOf(t, codex.scriptRT, main.ID, 1)
	if _, err := m.AskWithRuntime(ctx, "busy", nil, "claude-code", main.ID); err == nil {
		t.Fatal("switched during turn")
	}
	close(release)
	wait(1)
	for _, from := range []string{"", "old"} {
		if _, err := m.AskWithRuntime(ctx, "stale", nil, "claude-code", from); err == nil {
			t.Fatal("stale switch accepted")
		}
	}
	second := store.ModelChoice{Model: "sonnet", Effort: "high"}
	if _, err = m.AskWithRuntime(ctx, "second question", &second, "claude-code", main.ID); err != nil {
		t.Fatal(err)
	}
	wait(2)
	if _, err = m.AskWithRuntime(ctx, "third question", nil, "codex", main.ID); err != nil {
		t.Fatal(err)
	}
	wait(3)
	task, _ := m.Main(ctx)
	if task.ID != main.ID || task.Runtime != "codex" || task.SessionID != "codex-id" || task.Model != "" || task.Team.Selection != first || task.Team.Briefing != "" || task.Team.Sessions["claude-code"].Choice != second || task.Team.Sessions["claude-code"].SessionID != "sess-"+main.ID {
		t.Fatal("lost runtime state")
	}
	claude.mu.Lock()
	defer claude.mu.Unlock()
	codex.mu.Lock()
	defer codex.mu.Unlock()
	c := claude.specs[0]
	if c.SessionID != "" || c.ReadOnly || c.Model != "sonnet" || c.Effort != "high" || !strings.Contains(c.Prompt, "first question") || !strings.Contains(c.Prompt, "codex answer") || strings.Contains(c.Prompt, "codex answer\n```xiaoci") {
		t.Fatal("incorrect Claude handoff", c.Prompt)
	}
	for i, sp := range codex.specs {
		if sp.ReadOnly || sp.Model != first.Model || sp.Effort != "" || (i == 0 && sp.SessionID != "") || (i == 1 && (sp.SessionID != "codex-id" || !strings.Contains(sp.Prompt, "claude answer"))) {
			t.Fatalf("wrong Codex turn %d", i)
		}
	}
}

func TestAssistantQuestionDoesNotBlock(t *testing.T) {
	ctx := t.Context()
	m, st, rt := assistantRig(t, func(s agent.Spec) string {
		if strings.Contains(s.Prompt, "first-message") {
			return "```xiaoci\n[{\"op\":\"ask\",\"text\":\"选哪个环境？\"}]\n```"
		}
		return "done"
	})
	main, err := m.Ask(ctx, "first-message")
	if err != nil {
		t.Fatal(err)
	}
	wait := func(turns int) store.Task {
		var task store.Task
		waitFor(t, "turn idle", func() bool {
			task, _ = st.GetTask(ctx, main.ID)
			return task.Team != nil && task.Team.Turns == turns && !mainBusy(task)
		})
		return task
	}
	// afterMainTurn commits the applied result before persisting actions.
	// Observe the question itself, not just the turn counter.
	var id string
	waitFor(t, "persisted question", func() bool {
		task, err := st.GetTask(ctx, main.ID)
		if err != nil || task.Team == nil || mainBusy(task) || task.Team.Turns != 1 {
			return false
		}
		for k := range task.Team.Questions {
			id = k
		}
		return id != ""
	})
	if _, err = m.Ask(ctx, "unrelated"); err != nil {
		t.Fatal(err)
	}
	if len(wait(2).Team.Questions) != 1 {
		t.Fatal("unrelated message consumed pending question")
	}
	answer := AssistantInput{Text: "test", Question: id}
	if _, err = m.AssistantMessage(ctx, answer); err != nil {
		t.Fatal(err)
	}
	if len(wait(3).Team.Questions) != 0 || !strings.Contains(rt.prompts(main.ID)[2], "回复问题「选哪个环境？」：test") {
		t.Fatal("answer not delivered")
	}
	if _, err = m.AssistantMessage(ctx, answer); err == nil {
		t.Fatal("duplicate answer accepted")
	}
}

type inputMain struct {
	*scriptRT
	input   chan string
	release chan struct{}
}

func (r *inputMain) Run(ctx context.Context, sp agent.Spec, emit func(agent.Event)) error {
	if sp.PublishInput == nil {
		return r.scriptRT.Run(ctx, sp, emit)
	}
	if strings.Contains(sp.Prompt, "hold-test") {
		sp.PublishInput(func(_ context.Context, text string) error { r.input <- text; return nil })
		defer sp.PublishInput(nil)
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-r.release:
		}
	}
	return r.scriptRT.Run(ctx, sp, emit)
}

func TestAssistantConcurrentInput(t *testing.T) {
	ctx := t.Context()
	m, st, rt := assistantRig(t, func(agent.Spec) string { return "ok" })
	r := &inputMain{rt, make(chan string, 1), make(chan struct{})}
	defer func() {
		select {
		case <-r.release:
		default:
			close(r.release)
		}
	}()
	l, _ := m.link("mac")
	l.(LocalLink).N.RegisterRuntime(r)
	main, err := m.Ask(ctx, "hold-test")
	if err != nil {
		t.Fatal(err)
	}
	var ticket string
	waitFor(t, "native turn", func() bool { cur, _ := st.GetTask(ctx, main.ID); ticket = m.InputTicket(cur); return ticket != "" })
	in := AssistantInput{Text: "change direction", Mode: "steer", MainID: main.ID, Runtime: main.Runtime, Ticket: "stale"}
	if _, err = m.AssistantMessage(ctx, in); err == nil {
		t.Fatal("stale turn accepted")
	}
	in.Ticket = ticket
	if _, err = m.AssistantMessage(ctx, in); err != nil {
		t.Fatal(err)
	}
	if <-r.input != in.Text {
		t.Fatal("wrong input")
	}
	bg := AssistantInput{Text: "independent", Mode: "background", MainID: main.ID, Runtime: main.Runtime, Choice: &store.ModelChoice{Model: "sonnet", Effort: "high"}}
	if _, err = m.AssistantMessage(ctx, bg); err != nil {
		t.Fatal(err)
	}
	waitFor(t, "background work", func() bool {
		rt.mu.Lock()
		defer rt.mu.Unlock()
		return len(rt.specs) > 0 && rt.specs[0].TaskID != main.ID && rt.specs[0].Model == "sonnet" && rt.specs[0].Effort == "high"
	})
	cur, _ := st.GetTask(ctx, main.ID)
	if len(cur.Team.Inbox) != 0 || !mainBusy(cur) {
		t.Fatal("background task waited for main")
	}
	close(r.release)
	waitFor(t, "ticket invalidated", func() bool { return l.(LocalLink).N.InputTicket(main.ID) == "" })
	if _, err = m.AssistantMessage(ctx, in); err == nil {
		t.Fatal("ticket reused")
	}
	waitFor(t, "main idle", func() bool { cur, _ := st.GetTask(ctx, main.ID); return !mainBusy(cur) })
}
