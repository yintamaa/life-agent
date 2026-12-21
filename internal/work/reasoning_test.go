package work

import (
	"slices"
	"testing"
	"time"

	"github.com/yintamaa/life-agent/internal/node"
	"github.com/yintamaa/life-agent/internal/store"
	"github.com/yintamaa/life-agent/pkg/agent"
	"github.com/yintamaa/life-agent/pkg/reasoning"
)

func checkEfforts(t *testing.T, rt *scriptRT, id string, want ...string) {
	t.Helper()
	rt.mu.Lock()
	defer rt.mu.Unlock()
	var got []string
	for _, spec := range rt.specs {
		if spec.TaskID == id {
			got = append(got, spec.Effort)
		}
	}
	if !slices.Equal(got, want) {
		t.Fatalf("effort history %q, want %q", got, want)
	}
}

func TestWorkspaceEffortSessionOverrideAndReset(t *testing.T) {
	ctx := t.Context()
	m, st, rt := assistantRig(t, func(agent.Spec) string { return "ok" })
	settings := reasoning.Defaults{"claude-code": "high", "agy": "none"}
	m.SetReasoning(settings)
	settings["claude-code"] = "low"
	catalog, err := m.SessionModels(ctx, "mac", "repo", "claude-code")
	if err != nil || catalog.WorkspaceEffort != "high" || catalog.Effort != "" {
		t.Fatal(err, catalog)
	}
	task, err := m.Create(ctx, CreateReq{Agent: "dev", Instruction: "create"})
	if err != nil {
		t.Fatal(err)
	}
	check := func(explicit, workspace string) {
		t.Helper()
		got := waitStatus(t, st, task.ID, store.TaskIdle)
		if got.Effort != explicit || got.WorkspaceEffort != workspace {
			t.Fatalf("explicit=%q workspace=%q", got.Effort, got.WorkspaceEffort)
		}
	}
	check("", "high")
	for _, step := range []struct {
		pref                string
		override            *string
		explicit, workspace string
	}{
		{"low", nil, "", "low"}, {"low", ptr("max"), "max", ""}, {"medium", nil, "max", ""},
		{"medium", ptr(""), "", "medium"}, {"", nil, "", ""},
	} {
		m.SetReasoning(reasoning.Defaults{"claude-code": step.pref})
		if err = m.ContinueWithEffort(ctx, task.ID, "continue", step.override); err != nil {
			t.Fatal(err)
		}
		check(step.explicit, step.workspace)
	}
	checkEfforts(t, rt, task.ID, "high", "low", "max", "max", "medium", "")
}

func TestWorkspaceEffortQueues(t *testing.T) {
	for _, main := range []bool{false, true} {
		name := "ordinary"
		if main {
			name = "main"
		}
		t.Run(name, func(t *testing.T) {
			ctx := t.Context()
			m, st, rt := assistantRig(t, func(agent.Spec) string { return "ok" })
			live := &inputMain{rt, make(chan string, 1), make(chan struct{})}
			defer func() {
				select {
				case <-live.release:
				default:
					close(live.release)
				}
			}()
			link, _ := m.link("mac")
			link.(LocalLink).N.RegisterRuntime(live)
			set := func(level string) { m.SetReasoning(reasoning.Defaults{"claude-code": level}) }
			set("low")
			var task store.Task
			var err error
			if main {
				task, err = m.AskWithModel(ctx, "hold-test", &store.ModelChoice{WorkspaceEffort: "untrusted"}, "claude-code")
			} else {
				task, err = m.Create(ctx, CreateReq{Agent: "dev", Instruction: "hold-test"})
			}
			if err != nil {
				t.Fatal(err)
			}
			waitFor(t, "active", func() bool {
				now, _ := st.GetTask(ctx, task.ID)
				if main {
					return m.InputTicket(now) != ""
				}
				return m.TaskControls(ctx, now).Ticket != ""
			})
			set("medium")
			if main {
				_, err = m.Ask(ctx, "from today")
			} else {
				err = m.TaskAction(ctx, task.ID, TaskAction{Mode: "queue", TurnAt: task.TurnAt, Text: "queued"})
			}
			if err != nil {
				t.Fatal(err)
			}
			set("high")
			if main {
				if _, err = m.Ask(ctx, "following"); err != nil {
					t.Fatal(err)
				}
				next, _ := st.GetTask(ctx, task.ID)
				if next.Team.Selection.WorkspaceEffort != "low" || len(next.Team.InboxModels) != 2 || next.Team.InboxModels[0].WorkspaceEffort != "medium" {
					t.Fatal("changed in-flight or queued default")
				}
			}
			close(live.release)
			if main {
				promptsOf(t, rt, task.ID, 3)
				waitFor(t, "main complete", func() bool { task, _ := st.GetTask(ctx, task.ID); return !mainBusy(task) && len(task.Team.Inbox) == 0 })
				checkEfforts(t, rt, task.ID, "low", "medium", "high")
			} else {
				promptsOf(t, rt, task.ID, 2)
				waitStatus(t, st, task.ID, store.TaskIdle)
				m.Wait()
				checkEfforts(t, rt, task.ID, "low", "medium")
				if err = m.Continue(ctx, task.ID, "following"); err != nil {
					t.Fatal(err)
				}
				waitStatus(t, st, task.ID, store.TaskIdle)
				checkEfforts(t, rt, task.ID, "low", "medium", "high")
			}
		})
	}
}

func TestWorkspaceEffortModelCapabilities(t *testing.T) {
	p := Preset{Node: "node", Workspace: "project", Runtime: "codex"}
	pref := effortPreference{target: p, level: "max", models: node.ModelCatalog{Default: "one", Models: []node.ModelOption{
		{ID: "one", Efforts: []string{"max", "low"}}, {ID: "two", Efforts: []string{"low"}},
	}}}
	for _, tc := range []struct {
		choice store.ModelChoice
		want   string
	}{
		{store.ModelChoice{}, "max"}, {store.ModelChoice{Model: "two"}, ""}, {store.ModelChoice{Model: "unknown"}, ""},
		{store.ModelChoice{Effort: "low"}, ""}, {store.ModelChoice{WorkspaceEffort: "invalid"}, "max"},
	} {
		if got := pref.forChoice(p, tc.choice); got != tc.want {
			t.Fatalf("got %q for %+v", got, tc.choice)
		}
	}
	p.Runtime = "t3"
	if got := pref.forChoice(p, store.ModelChoice{}); got != "" {
		t.Fatal("preference crossed runtime boundary")
	}
}

func TestWorkspaceEffortResidentSchedule(t *testing.T) {
	ctx := t.Context()
	m, rt := automationTest(t)
	def, err := m.SaveTemplate(ctx, "", store.TemplateSpec{Kind: store.Resident, Name: "daily", Agent: "dev", IntervalMinutes: 5, Prompt: "scheduled"})
	if err != nil {
		t.Fatal(err)
	}
	send := func(pref string) string {
		t.Helper()
		m.SetReasoning(reasoning.Defaults{"claude-code": pref})
		task, err := m.Create(ctx, CreateReq{ResidentID: def.ID, Instruction: "manual"})
		if err != nil {
			t.Fatal(err)
		}
		waitStatus(t, m.store, task.ID, store.TaskIdle)
		return task.ID
	}
	id := send("high")
	m.tickAutomation(ctx, def.NextAt.Add(time.Second))
	timer := waitStatus(t, m.store, id, store.TaskIdle)
	if !timer.Automatic || timer.WorkspaceEffort != "" || send("low") != id {
		t.Fatal("scheduled and manual messages should stay separate in one resident session")
	}
	checkEfforts(t, rt, id, "high", "", "low")
}

func TestWorkspaceEffortLeadAndInternalTurns(t *testing.T) {
	ctx := t.Context()
	m, st, rt := assistantRig(t, func(agent.Spec) string { return "ok" })
	m.SetReasoning(reasoning.Defaults{"claude-code": "high"})
	for _, tt := range []struct {
		name string
		req  CreateReq
		want string
	}{
		{"team lead", CreateReq{Team: true}, "high"},
		{"scheduled", CreateReq{Automatic: true}, ""},
		{"internal review", CreateReq{readOnly: true, reservedID: reservedTaskID()}, ""},
		{"workflow", CreateReq{reservedID: reservedTaskID()}, ""},
	} {
		t.Run(tt.name, func(t *testing.T) {
			tt.req.Agent, tt.req.Instruction = "dev", "check"
			task, err := m.Create(ctx, tt.req)
			if err != nil {
				t.Fatal(err)
			}
			waitStatus(t, st, task.ID, store.TaskIdle)
			checkEfforts(t, rt, task.ID, tt.want)
			if tt.req.readOnly {
				rt.mu.Lock()
				defer rt.mu.Unlock()
				if !rt.specs[len(rt.specs)-1].ReadOnly {
					t.Fatal("review lost read-only protection")
				}
			}
		})
	}
}

func TestWorkspaceEffortBackground(t *testing.T) {
	ctx := t.Context()
	m, st, rt := assistantRig(t, func(agent.Spec) string { return "ok" })
	m.SetReasoning(reasoning.Defaults{"claude-code": "low"})
	main, err := m.Ask(ctx, "main")
	if err != nil {
		t.Fatal(err)
	}
	waitFor(t, "main settled", func() bool { v, _ := st.GetTask(ctx, main.ID); return isMain(v) && !mainBusy(v) })
	m.SetReasoning(reasoning.Defaults{"claude-code": "medium"})
	_, err = m.AssistantMessage(ctx, AssistantInput{Mode: "background", Text: "separate", MainID: main.ID, Runtime: main.Runtime, Choice: &store.ModelChoice{WorkspaceEffort: "untrusted"}})
	if err != nil {
		t.Fatal(err)
	}
	var id string
	waitFor(t, "background turn", func() bool {
		rt.mu.Lock()
		defer rt.mu.Unlock()
		for _, spec := range rt.specs {
			if spec.TaskID != main.ID {
				id = spec.TaskID
				return true
			}
		}
		return false
	})
	task := waitStatus(t, st, id, store.TaskIdle)
	if task.WorkspaceEffort != "medium" || task.Team == nil || task.Team.Selection.Effort != "" || task.Team.Selection.WorkspaceEffort != "" {
		t.Fatal("background default promoted to a sticky choice")
	}
	checkEfforts(t, rt, id, "medium")
	m.SetReasoning(reasoning.Defaults{"claude-code": "high"})
	if err = m.Continue(ctx, id, "again"); err != nil {
		t.Fatal(err)
	}
	waitStatus(t, st, id, store.TaskIdle)
	checkEfforts(t, rt, id, "medium", "high")
}
