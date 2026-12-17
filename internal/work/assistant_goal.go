package work

import (
	"context"
	"errors"
	"fmt"
	"slices"
	"strings"

	"github.com/yintamaa/life-agent/internal/store"
)

func (m *Manager) newGoal(ctx context.Context, text, mode string, limit int) (*store.AssistantGoal, error) {
	if limit == 0 {
		limit = 12
	}
	if limit < 3 || limit > 30 || (mode != "focus" && mode != "team" && mode != "compare") {
		return nil, errors.New("请选择目标模式及 3 到 30 轮的上限")
	}
	if notes, err := m.store.OpenNotes(ctx); err != nil || len(notes) != 0 {
		return nil, errors.New("请先处理未关闭的便签，避免混入新目标")
	}
	if mode != "focus" {
		roles := m.AssistantRoles(ctx, m.Agents(ctx))
		ready := false
		for _, worker := range roles {
			if !worker.Available || worker.Kind != "worker" {
				continue
			}
			workerPreset, _ := m.preset(worker.Agent)
			for _, reviewer := range roles {
				preset, ok := m.preset(reviewer.Agent)
				if ok && reviewer.Available && reviewer.Kind == "reviewer" && preset.Node == workerPreset.Node && preset.Workspace == workerPreset.Workspace {
					ready = true
				}
			}
		}
		if !ready || m.Assistant.maxOpen() < 2 {
			return nil, errors.New("需要同工作区可用的执行和复核角色，且至少允许两张便签")
		}
	}
	return &store.AssistantGoal{ID: newNoteID(), Mode: mode, State: "active", Target: text, Limit: limit}, nil
}

func (m *Manager) goalPrompt(ctx context.Context, goal *store.AssistantGoal) string {
	if !goal.Open() {
		return ""
	}
	var out strings.Builder
	fmt.Fprintf(&out, "\n## 持续目标（第 %d/%d 轮）\n%s\n", goal.Turns, goal.Limit, goal.Target)
	out.WriteString(`持续推进到能交付。每轮先看已有证据，只做下一步，禁止重复派活。用户追加要求优先。需要授权或关键决策用 ask，等待审批时不要绕过。不要自行发布、发送消息或改变权限。
交付时先给用户说明结果、验证和遗留问题，最后单独用 xiaoci 数组 [{"op":"finish","evidence":"具体交付物和验证结果","lesson":"可复用的步骤及适用条件","winner":"选中的执行便签 ID"}]。所有便签须先关闭。未验证的结论不要当成证据。
`)
	if goal.Mode != "focus" {
		out.WriteString("必须用 role_id 派执行便签，预留复核名额。每份执行回报先派独立 reviewer 便签，review_of 指向原便签。先验收复核便签，再验收原件；返工后重新复核。winner 必填。\n")
		if goal.Mode == "compare" {
			out.WriteString("至少派两个不同方案，各自一张独立执行便签，可复用同一角色。先按相同标准验证两份方案，避免同时写入共享文件。finish 的 feedback 填两种方案的差异和选择理由。不要自行合并分支。\n")
		}
	}
	for _, id := range goal.Notes {
		if note, err := m.store.GetNote(ctx, id); err == nil && note.State == store.NoteClosed {
			fmt.Fprintf(&out, "已关闭 %s %q %s %s\n", id, note.Title, note.Outcome, clip(evidenceOf(note.Checks, ""), 250))
		}
	}
	return out.String()
}

func (m *Manager) reviewed(ctx context.Context, goal *store.AssistantGoal, target store.Note) bool {
	seq, err := m.store.LastEventSeq(ctx, target.TaskID, "result")
	if err != nil || seq == 0 {
		return false
	}
	for _, id := range goal.Notes {
		note, err := m.store.GetNote(ctx, id)
		if err != nil || !goalAccepted(note) {
			continue
		}
		task, err := m.store.GetTask(ctx, note.TaskID)
		if err == nil && task.Team != nil && task.Team.ReviewOf == target.ID && task.Team.ReviewResult == seq {
			return true
		}
	}
	return false
}

func goalAccepted(note store.Note) bool {
	return note.Outcome == store.OutcomeAccepted && note.State == store.NoteClosed && len(note.Checks) > 0 && len(note.Checks) == len(note.DoneWhen) && !slices.ContainsFunc(note.Checks, func(check store.Check) bool {
		return !check.Met || strings.TrimSpace(check.Evidence) == ""
	})
}

func (m *Manager) finishGoal(ctx context.Context, team *store.Team, result action) error {
	goal := team.Goal
	if len(team.Questions)+len(team.Inbox)+len(team.Signals) != 0 {
		return errors.New("先处理待答问题、新要求和督办回报")
	}
	if notes, err := m.store.OpenNotes(ctx); err != nil || len(notes) > 0 {
		return errors.New("还有未关闭的便签，请先验收")
	}
	if strings.TrimSpace(result.Evidence) == "" || strings.TrimSpace(result.Lesson) == "" {
		return errors.New("交付需要 evidence 和 lesson")
	}
	if goal.Mode != "focus" {
		var candidates []string
		for _, id := range goal.Notes {
			note, err := m.store.GetNote(ctx, id)
			if err != nil || !goalAccepted(note) {
				continue
			}
			task, err := m.store.GetTask(ctx, note.TaskID)
			if err == nil && task.Team != nil && task.Team.RoleID != "" && task.Team.ReviewOf == "" && m.reviewed(ctx, goal, note) {
				candidates = append(candidates, id)
			}
		}
		if !slices.Contains(candidates, result.Winner) {
			return errors.New("winner 必须是本目标中已独立复核并验收的执行便签")
		}
		if goal.Mode == "compare" {
			if len(candidates) < 2 || strings.TrimSpace(result.Feedback) == "" {
				return errors.New("比选需要两份独立复核通过的交付和 feedback 取舍理由")
			}
			result.Evidence += "\n取舍依据：" + result.Feedback
		}
		goal.Winner = result.Winner
	}
	goal.State, goal.Evidence, goal.Lesson = "done", clipKeepLines(result.Evidence, 4000), clipKeepLines(result.Lesson, 2000)
	goal.Reason = ""
	return nil
}

func (m *Manager) advanceGoal(ctx context.Context, team *store.Team, started, applied, problems []string) {
	goal := team.Goal
	if !goal.Open() {
		return
	}
	goal.Notes = append(goal.Notes, started...)
	if goal.Turns >= goal.Limit {
		goal.State, goal.Reason = "paused", "本次轮次已用完"
		return
	}
	if len(applied) > 0 {
		goal.Idle = 0
	}
	if len(team.Questions)+len(team.Inbox)+len(team.Signals) > 0 {
		return
	}
	notes, err := m.store.OpenNotes(ctx)
	if err != nil {
		goal.State, goal.Reason = "paused", "无法读取便签状态"
		return
	}
	for _, note := range notes {
		if note.State == store.NoteRunning || note.State == store.NoteNeedsUser {
			return
		}
	}
	if len(applied) == 0 {
		goal.Idle++
	}
	if goal.Idle >= 2 {
		goal.State, goal.Reason = "paused", "连续两轮没有可执行动作，请核对进度"
		if len(problems) > 0 {
			goal.Reason += "：" + clip(problems[0], 150)
		}
		return
	}
	team.Signals = append(team.Signals, "目标尚未交付。检查已完成事项并推进下一步；如已达标，请单独提交 finish。")
}

func (m *Manager) ControlGoal(ctx context.Context, id, command string) error {
	m.teamMu.Lock()
	defer m.teamMu.Unlock()
	main, ok := m.Main(ctx)
	if !ok || main.Team.Retired || !main.Team.Goal.Open() || main.Team.Goal.ID != id {
		return errors.New("目标已变化，请刷新")
	}
	team := main.Team
	goal := team.Goal
	switch command {
	case "pause":
		goal.State, goal.Reason = "paused", "已暂停调度，已启动的回合仍会运行"
	case "resume":
		if goal.State != "paused" || mainBusy(main) {
			return errors.New("请等当前回合结束后再恢复")
		}
		if goal.Turns >= goal.Limit {
			goal.Limit += 6
		}
		goal.State, goal.Reason, goal.Idle = "active", "", 0
		team.Signals = append(team.Signals, "用户恢复了目标。先核对已有产物和便签，再继续。")
	case "end":
		if mainBusy(main) {
			return errors.New("请先暂停调度，等本轮结束再退出")
		}
		goal.State, goal.Reason = "ended", "已退出目标模式，已有便签仍可单独处理"
		team.Signals, team.ActionErrors = nil, nil
	default:
		return errors.New("未知操作")
	}
	if err := m.setTeam(ctx, main.ID, *team); err != nil {
		return err
	}
	if command == "resume" {
		return m.deliver(ctx, main)
	}
	return nil
}
