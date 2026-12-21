package work

import (
	"context"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/yintamaa/life-agent/internal/node"
	"github.com/yintamaa/life-agent/internal/store"
	"github.com/yintamaa/life-agent/pkg/agent"
	"github.com/yintamaa/life-agent/pkg/goal"
)

func liveGoalManager(t *testing.T) (*Manager, *store.Store, context.Context) {
	t.Helper()
	routine, complex := os.Getenv("LIFE_GOAL_ROUTINE"), os.Getenv("LIFE_GOAL_COMPLEX")
	if routine == "" || complex == "" {
		t.Skip("set both LIFE_GOAL_ROUTINE and LIFE_GOAL_COMPLEX to run a paid Codex goal")
	}
	manager, database, _ := assistantRig(t, nil)
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Minute)
	t.Cleanup(cancel)
	local, err := node.New(node.Config{Name: "live", DataDir: t.TempDir(), MaxConcurrent: 2, Workspaces: []node.Workspace{{Name: "empty", Path: t.TempDir()}}}, manager, "/bin/true")
	if err != nil {
		t.Fatal(err)
	}
	local.RegisterRuntime(&agent.Codex{Sandbox: "read-only"})
	go local.Serve(ctx)
	manager.Attach(LocalLink{N: local})
	manager.Presets = []Preset{{Name: "xiaoci", Node: "live", Workspace: "empty", Runtime: "codex", Model: complex},
		{Name: "dev", Node: "live", Workspace: "empty", Runtime: "codex", GoalModels: goal.Policy{Routine: routine, Complex: complex}}}
	for _, kind := range []string{"worker", "reviewer"} {
		_, err := manager.SaveTemplate(ctx, "", store.TemplateSpec{Kind: store.Resident, Agent: "dev", Name: kind, AssistantRole: kind, Notes: "只做纸面推演，给出反例与推导，禁止使用工具或读写文件"})
		if err != nil {
			t.Fatal(err)
		}
	}
	return manager, database, ctx
}

func TestLiveCodexFocus(t *testing.T) {
	manager, _, ctx := liveGoalManager(t)
	_, err := manager.AssistantMessage(ctx, AssistantInput{Text: "静态口算 17×23，给出结果和一行验算，禁止工具和文件操作。", GoalMode: "focus", GoalLimit: 3})
	if err != nil {
		t.Fatal(err)
	}
	for ctx.Err() == nil {
		main, ok := manager.Main(ctx)
		if ok && main.Team.Goal != nil && main.Team.Goal.State != "active" {
			current := main.Team.Goal
			t.Logf("goal %+v", current)
			if current.State != "done" || len(current.Notes) != 0 || !strings.Contains(main.Result, "391") {
				t.Fatal("simple goal failed or unnecessarily delegated")
			}
			return
		}
		time.Sleep(time.Second)
	}
	t.Fatal(ctx.Err())
}

func TestLiveCodexGoal(t *testing.T) {
	manager, database, ctx := liveGoalManager(t)
	_, err := manager.AssistantMessage(ctx, AssistantInput{Text: "只做静态推演，禁止工具和文件操作。分别审查两段独立的 Go 表达式，分别给一个反例、预期和修法，逐项独立复核后汇总。甲：非负整数 n 除以 10 向上取整，用 n/10，检查 n=11。乙：判断整数 x 在闭区间 [1,9] 内，用 x>1 && x<9，检查 x=9。", GoalMode: "team", GoalLimit: 12})
	if err != nil {
		t.Fatal(err)
	}
	last := ""
	for ctx.Err() == nil {
		main, ok := manager.Main(ctx)
		if !ok || main.Team.Goal == nil {
			t.Fatal("missing goal")
		}
		current := main.Team.Goal
		if last != main.Result {
			last = main.Result
			t.Log(current.Turns, clip(last, 240), main.Team.ActionErrors)
		}
		if current.State != "active" {
			t.Logf("goal %+v", current)
			for _, item := range current.Assignments {
				task, _ := database.GetTask(ctx, item.TaskID)
				t.Log(item.Title, task.Status, clip(task.Error, 180))
			}
			if current.State != "done" || len(current.Assignments) < 4 || current.FirstReport == 0 || !strings.Contains(last, "11") || !strings.Contains(last, "9") {
				t.Fatal("goal incomplete", clip(main.Error, 240))
			}
			return
		}
		time.Sleep(time.Second)
	}
	t.Fatal(ctx.Err())
}
