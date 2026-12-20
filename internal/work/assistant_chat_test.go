package work

import (
	"context"
	"strings"
	"testing"

	"github.com/yintamaa/life-agent/internal/store"
	"github.com/yintamaa/life-agent/pkg/agent"
)

type chatRuntime struct{ *codexMain }

func (rt *chatRuntime) Run(ctx context.Context, s agent.Spec, emit func(agent.Event)) error {
	if s.Chat == nil {
		return rt.codexMain.Run(ctx, s, emit)
	}
	s.Preview("live")
	emit(agent.Event{Type: agent.EvResult, Chat: true, Text: "晚霞\n```xiaoci\n[{\"op\":\"ask\",\"text\":\"never\"}]\n```"})
	return nil
}

func TestChatCannotActAndNativeContinuation(t *testing.T) {
	m, st, _ := assistantRig(t, func(agent.Spec) string { return "" })
	m.Presets[0].Runtime = "codex"
	l, _ := m.link("mac")
	rt := &chatRuntime{&codexMain{&scriptRT{reply: func(s agent.Spec) string { return "done" }}}}
	l.(LocalLink).N.RegisterRuntime(rt)
	ctx := t.Context()
	first, err := m.Ask(ctx, "什么是日落")
	if err != nil {
		t.Fatal(err)
	}
	waitFor(t, "chat result", func() bool { cur, _ := m.Main(ctx); return CanStartTopic(cur) })
	cur, _ := m.Main(ctx)
	if cur.SessionID != "" || len(cur.Team.Questions) > 0 || m.AssistantPreview(cur.ID) != "" {
		t.Fatal("unexpected native state")
	}
	events, _ := st.TaskEvents(ctx, first.ID, 0, 100)
	for _, e := range events {
		if e.Type == EvActions {
			t.Fatal("action interpreted")
		}
	}
	if _, err := m.Ask(ctx, "读取文件"); err != nil {
		t.Fatal(err)
	}
	waitFor(t, "native result", func() bool { cur, _ := m.Main(ctx); return CanStartTopic(cur) && cur.SessionID != "" })
	rt.mu.Lock()
	defer rt.mu.Unlock()
	if len(rt.specs) != 1 {
		t.Fatal(len(rt.specs))
	}
	p := rt.specs[0].Prompt
	if !strings.Contains(p, "晚霞") || strings.Contains(p, "never") || strings.Count(p, "读取文件") != 1 || !strings.Contains(p, "## 怎么操作") {
		t.Fatal("bad bridge")
	}
}

func TestChatBoundaries(t *testing.T) {
	m, _, _ := assistantRig(t, func(agent.Spec) string { return "" })
	for _, tc := range []struct {
		team    store.Team
		session string
	}{
		{store.Team{Goal: &store.AssistantGoal{State: "active"}}, ""},
		{store.Team{InFlightSignals: []string{"supervise"}}, ""},
		{store.Team{Briefing: "handoff"}, ""},
		{store.Team{TurnRetries: 1}, ""},
		{store.Team{}, "native"},
	} {
		tm := tc.team
		tm.Role = store.TeamMain
		tm.InFlightInbox = []string{"hello"}
		task := store.Task{Team: &tm, Runtime: "codex", SessionID: tc.session}
		turn := taskTurn(task, "full", false)
		m.prepareAssistant(t.Context(), task, &turn)
		if turn.Chat != nil {
			t.Fatalf("lost native context: %+v", tc)
		}
	}
}
