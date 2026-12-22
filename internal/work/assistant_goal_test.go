package work

import (
	"context"
	"encoding/json"
	"strings"
	"sync/atomic"
	"testing"

	"github.com/yintamaa/life-agent/internal/store"
	"github.com/yintamaa/life-agent/pkg/agent"
	"github.com/yintamaa/life-agent/pkg/goal"
)

func goalActions(actions ...action) string {
	body, _ := json.Marshal(actions)
	return "```xiaoci\n" + string(body) + "\n```"
}

func TestAssistantGoalPauseResume(t *testing.T) {
	ctx := context.Background()
	var turns atomic.Int32
	manager, _, runtime := assistantRig(t, func(spec agent.Spec) string {
		if turns.Add(1) <= 2 {
			return "我再看看"
		}
		return goalActions(action{Op: "finish", Evidence: "检查清单已核对", Lesson: "先核对输入"})
	})
	main, err := manager.AssistantMessage(ctx, AssistantInput{Text: "核对清单", GoalMode: "focus", GoalLimit: 3})
	if err != nil {
		t.Fatal(err)
	}
	id := main.Team.Goal.ID
	waitFor(t, "no progress pause", func() bool {
		current, _ := manager.Main(ctx)
		return current.Team.Goal.State == "paused"
	})
	manager.assistantTick(ctx)
	if turns.Load() != 2 || manager.ControlGoal(ctx, "stale", "resume") == nil {
		t.Fatal("stale resume or unbounded retry")
	}
	if _, err := manager.Handoff(ctx); err == nil {
		t.Fatal("handoff dropped active goal")
	}
	if err := manager.ControlGoal(ctx, id, "resume"); err != nil {
		t.Fatal(err)
	}
	waitFor(t, "goal complete", func() bool {
		current, _ := manager.Main(ctx)
		return current.Team.Goal.State == "done" && current.Team.Goal.Turns == 3
	})
	for _, prompt := range runtime.prompts(main.ID) {
		if !strings.Contains(prompt, "核对清单") {
			t.Fatal("goal not carried forward")
		}
	}
}

func TestAssistantGoalPausedWhileRunning(t *testing.T) {
	ctx := context.Background()
	wait := make(chan struct{})
	manager, database, runtime := assistantRig(t, func(spec agent.Spec) string {
		<-wait
		return startDev
	})
	main, err := manager.AssistantMessage(ctx, AssistantInput{Text: "先分析", GoalMode: "focus"})
	if err != nil {
		close(wait)
		t.Fatal(err)
	}
	promptsOf(t, runtime, main.ID, 1)
	err = manager.ControlGoal(ctx, main.Team.Goal.ID, "pause")
	close(wait)
	if err != nil {
		t.Fatal(err)
	}
	waitFor(t, "paused main", func() bool {
		current, ok := manager.Main(ctx)
		return ok && !mainBusy(current)
	})
	reloaded := New(database)
	reloaded.assistantTick(ctx)
	current, ok := reloaded.Main(ctx)
	notes, err := database.OpenNotes(ctx)
	if err != nil || len(notes) != 0 || !ok || current.Team.Goal.State != "paused" {
		t.Fatal("pause lost or late actions executed")
	}
	if err := reloaded.ControlGoal(ctx, current.Team.Goal.ID, "end"); err != nil {
		t.Fatal(err)
	}
	if err := manager.ControlGoal(ctx, current.Team.Goal.ID, "resume"); err == nil {
		t.Fatal("ended goal resumed")
	}
}

func TestAssistantGoalCompare(t *testing.T) {
	ctx := context.Background()
	var database *store.Store
	var worker, reviewer store.Template
	manager, db, _ := assistantRig(t, func(spec agent.Spec) string {
		if strings.Contains(spec.Prompt, "## 便签任务") {
			if spec.ReadOnly && spec.Model == "large" && strings.Contains(spec.Prompt, "同一测试集") {
				return "核实通过\nLESSON_OK"
			}
			return "测试通过"
		}
		notes, _ := database.ListNotes(ctx, 20)
		if len(notes) == 0 {
			first := action{Op: "start", RoleID: worker.ID, Tier: "routine", RouteReason: "固定测试", Specialty: "性能", Title: "方案甲", Instruction: "甲", DoneWhen: []string{"测试通过"}}
			second := first
			second.Title, second.Instruction, second.Specialty = "方案乙", "乙", "成本"
			return goalActions(first, second)
		}
		var actions []action
		var winner string
		for _, note := range notes {
			task, _ := database.GetTask(ctx, note.TaskID)
			if task.Team == nil || task.Team.ReviewOf != "" {
				continue
			}
			if note.Title == "方案乙" {
				winner = note.ID
			}
			if note.State != store.NoteReview {
				continue
			}
			var review store.Note
			for _, candidate := range notes {
				check, _ := database.GetTask(ctx, candidate.TaskID)
				if check.Team != nil && check.Team.ReviewOf == note.ID {
					review = candidate
				}
			}
			if review.ID == "" {
				actions = append(actions, action{Op: "start", RoleID: reviewer.ID, ReviewOf: note.ID, Lesson: "比较时使用同一测试集", Title: "核实" + note.Title, Instruction: "验证", DoneWhen: []string{"核实结果"}})
			} else if review.State == store.NoteReview {
				for _, item := range []store.Note{review, note} {
					actions = append(actions, action{Op: "review", Note: item.ID, Verdict: "accepted", Checks: []store.Check{{Criterion: item.DoneWhen[0], Met: true, Evidence: "测试日志"}}})
				}
			}
		}
		if len(actions) > 0 {
			return goalActions(actions...)
		}
		return goalActions(action{Op: "finish", Winner: winner, Feedback: "乙成本低", Lesson: "比较时使用同一测试集", Evidence: "甲乙均跑通"})
	})
	database = db
	manager.Presets[1].GoalModels = goal.Policy{Routine: "small", Complex: "large"}
	if _, err := manager.newGoal(ctx, "比较", "compare", 12); err == nil {
		t.Fatal("missing roles allowed")
	}
	var err error
	worker, err = manager.SaveTemplate(ctx, "", store.TemplateSpec{Kind: store.Resident, Agent: "dev", Name: "开发者", AssistantRole: "worker", Notes: "重视性能"})
	if err != nil {
		t.Fatal(err)
	}
	reviewer, err = manager.SaveTemplate(ctx, "", store.TemplateSpec{Kind: store.Resident, Agent: "dev", Name: "复核者", AssistantRole: "reviewer", Notes: "独立验证"})
	if err != nil {
		t.Fatal(err)
	}
	_, err = manager.AssistantMessage(ctx, AssistantInput{Text: "比较两份交付", GoalMode: "compare"})
	if err != nil {
		t.Fatal(err)
	}
	waitFor(t, "compare settlement", func() bool {
		current, _ := manager.Main(ctx)
		return current.Team.Goal.State != "active"
	})
	current, _ := manager.Main(ctx)
	goal := current.Team.Goal
	if len(goal.Assignments) != 4 || goal.FirstReport < goal.StartedAt || goal.FinishedAt < goal.FirstReport || goal.LessonReview == "" {
		t.Fatalf("incomplete goal history %+v", goal)
	}
	for _, assignment := range goal.Assignments {
		if assignment.ReviewOf == "" && assignment.Model != "small" || assignment.ReviewOf != "" && assignment.Model != "large" {
			t.Fatal(assignment)
		}
	}
	if goal.State != "done" || len(goal.Notes) != 4 || !strings.Contains(goal.Evidence, "乙成本低") {
		t.Fatalf("goal %+v", goal)
	}
	waitFor(t, "independently reviewed project lesson", func() bool {
		rows, err := database.Knowledge(ctx, "active", "同一测试集")
		return err == nil && len(rows) == 1 && rows[0].Automatic && rows[0].Kind == "经验" && rows[0].Shared && rows[0].Project == "repo"
	})
	winner, _ := database.GetNote(ctx, goal.Winner)
	task, _ := database.GetTask(ctx, winner.TaskID)
	for _, usage := range []string{`{"input_tokens":7,"cached_input_tokens":3,"output_tokens":2}`, `truncated`, `{"output_tokens":20}`} {
		_, _ = database.AppendTaskEvent(ctx, task.ID, "result", map[string]string{"input": usage}, current.UpdatedAt)
	}
	if tokens, err := database.ReportedTokens(ctx, task.ID); err != nil || tokens != 9 {
		t.Fatal(tokens, err)
	}
	if winner.Title != "方案乙" || task.Team == nil || task.Team.RoleName != "开发者 · 成本" {
		t.Fatal("incorrect winner")
	}
	events, _ := database.TaskEvents(ctx, current.ID, 0, 100)
	found := false
	for _, event := range events {
		if event.Type == EvActions && strings.Contains(string(event.Payload), "乙成本低") {
			found = true
		}
	}
	if !found {
		t.Fatal("missing goal history")
	}
	_, _ = database.AppendTaskEvent(ctx, winner.TaskID, "result", map[string]string{"text": "又改了一次"}, current.UpdatedAt)
	if manager.reviewed(ctx, goal, winner) {
		t.Fatal("stale review accepted")
	}
}
