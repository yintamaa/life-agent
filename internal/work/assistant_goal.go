package work

import (
	"context"
	"errors"
	"fmt"
	"slices"
	"strings"
	"time"

	"github.com/yintamaa/life-agent/internal/store"
	"github.com/yintamaa/life-agent/pkg/goal"
	"github.com/yintamaa/life-agent/pkg/roles"
)

func (m *Manager) ReviewIssue(roster []AssistantRole) string {
	var available []roles.Member
	for _, role := range roster {
		if preset, ok := m.preset(role.Agent); ok && role.Available {
			available = append(available, roles.Member{Kind: role.Kind, Scope: roles.Scope{Node: preset.Node, Workspace: preset.Workspace}})
		}
	}
	return roles.ReviewIssue(available, m.Assistant.maxOpen())
}

func (m *Manager) newGoal(ctx context.Context, text, mode string, limit int) (*store.AssistantGoal, error) {
	created, err := goal.New(newNoteID(), text, mode, limit)
	if err != nil {
		return nil, err
	}
	if notes, err := m.store.OpenNotes(ctx); err != nil || len(notes) != 0 {
		return nil, errors.New("请先处理未完成的任务，再开始新目标")
	}
	if created.RequiresReview() {
		if issue := m.ReviewIssue(m.AssistantRoles(ctx, m.Agents(ctx))); issue != "" {
			return nil, errors.New(issue)
		}
	}
	return created, nil
}

func (m *Manager) goalPrompt(ctx context.Context, goal *store.AssistantGoal) string {
	if !goal.Open() {
		return ""
	}
	var out strings.Builder
	fmt.Fprintf(&out, "\n## 持续目标（第 %d/%d 轮）\n%s\n", goal.Turns, goal.Limit, goal.Target)
	out.WriteString(`持续推进到能交付。每轮先看已有证据，只做下一步，禁止重复派活。用户追加要求优先。需要授权或关键决策用 ask，等待审批时不要绕过。不要自行发布、发送消息或改变权限。
复核岗禁止填 specialty。派复核时用 lesson 提交一句含适用条件的候选经验。若下方有已核对经验，finish 优先填 lesson_review（对应复核便签 ID）与 winner（对应执行便签 ID），系统直接引用该经验，不要改写。否则填 lesson 留作草稿。
先决定分工：持续推进模式下简单目标自行完成。能独立开始和验收的工作同一轮并行 start，有依赖或写入冲突的按顺序执行。优先按角色分派，给出停止条件，证据冲突时让执行者交回主控。每次 start 填 tier 和 route_reason（简短说明选择依据）：明确、低风险的重复工作用 routine，常规实现 standard，疑难分析、关键决策与复核 complex。仅由宿主按预设映射模型，不可自行指定模型。若档位不可用，报告原因，核对后可用 standard 重派。
交付时先给用户说明结果、验证和遗留问题，最后单独用 xiaoci 数组 [{"op":"finish","evidence":"具体交付物和验证结果","lesson":"可复用的步骤及适用条件","winner":"选中的执行便签 ID"}]。所有便签须先关闭。未验证的结论不要当成证据。
`)
	if goal.Integration {
		out.WriteString("这是产品实现任务。按用户点名的每项能力分别核对正式入口、真实执行结果、失败恢复和未验证项。禁止自行缩小验收范围。finish 仅提交隔离候选，不能声称已上线或代替宿主验收。\n")
	}
	if goal.RequiresReview() {
		out.WriteString("必须用 role_id 派执行便签，预留复核名额。每份执行回报先派独立 reviewer 便签，review_of 指向原便签。先验收复核便签，再验收原件；返工后重新复核。winner 必填。\n")
		if goal.Mode == "compare" {
			out.WriteString("至少派两个不同方案，各自一张独立执行便签，可复用同一角色。先按相同标准验证两份方案，避免同时写入共享文件。finish 的 feedback 填两种方案的差异和选择理由。不要自行合并分支。\n")
		}
	} else {
		out.WriteString("持续推进中若涉及高风险修改、证据冲突，且有可用复核角色，先安排独立只读复核再验收。自己完成目标时省略 winner。\n")
	}
	for _, id := range goal.Notes {
		if note, err := m.store.GetNote(ctx, id); err == nil && note.State == store.NoteClosed {
			fmt.Fprintf(&out, "已关闭 %s %q %s %s\n", id, note.Title, note.Outcome, clip(evidenceOf(note.Checks, ""), 250))
			if note.Verified() {
				if task, err := m.store.GetTask(ctx, note.TaskID); err == nil && confirmedLesson(task) != "" {
					fmt.Fprintf(&out, "已核对经验 lesson_review=%s winner=%s 内容=%q（返工后失效）\n", id, task.Team.ReviewOf, clip(confirmedLesson(task), 250))
				}
			}
		}
	}
	return out.String()
}

func confirmedLesson(task store.Task) string {
	if task.Team != nil && task.Team.ReviewOf != "" && strings.HasSuffix("\n"+strings.TrimSpace(task.Result), "\nLESSON_OK") {
		return task.Team.ReviewLesson
	}
	return ""
}

func (m *Manager) results(ctx context.Context, current *goal.Goal, reviewsOnly bool) []goal.Result {
	var results []goal.Result
	for _, id := range current.Notes {
		note, err := m.store.GetNote(ctx, id)
		if err != nil || !note.Verified() {
			continue
		}
		task, err := m.store.GetTask(ctx, note.TaskID)
		if err != nil || task.Team == nil {
			continue
		}
		result := goal.Result{ID: id, Accepted: true, RoleID: task.Team.RoleID, ReviewOf: task.Team.ReviewOf, ReviewVersion: task.Team.ReviewResult}
		result.Lesson = confirmedLesson(task)
		if result.ReviewOf == "" {
			if reviewsOnly {
				continue
			}
			result.Version, err = m.store.LastEventSeq(ctx, note.TaskID, "result")
			if err != nil {
				continue
			}
		}
		results = append(results, result)
	}
	return results
}

func (m *Manager) reviewed(ctx context.Context, current *goal.Goal, target store.Note) bool {
	seq, err := m.store.LastEventSeq(ctx, target.TaskID, "result")
	return err == nil && goal.Reviewed(m.results(ctx, current, true), target.ID, seq)
}

func (m *Manager) finishGoal(ctx context.Context, team *store.Team, result action) error {
	notes, err := m.store.OpenNotes(ctx)
	if err != nil {
		return err
	}
	delivery := goal.Delivery{
		Pending: len(team.Questions)+len(team.Inbox)+len(team.Signals) != 0, OpenWork: len(notes) > 0,
		Evidence: result.Evidence, Lesson: result.Lesson, Feedback: result.Feedback, Winner: result.Winner, LessonReview: result.LessonReview,
	}
	if (team.Goal.RequiresReview() || result.Winner != "" || result.LessonReview != "") && !delivery.Pending && !delivery.OpenWork {
		delivery.Results = m.results(ctx, team.Goal, false)
	}
	if err := team.Goal.Finish(delivery); err != nil {
		return err
	}
	team.Goal.Evidence = clipKeepLines(team.Goal.Evidence, 4000)
	team.Goal.Lesson = clipKeepLines(team.Goal.Lesson, 2000)
	m.snapshotAssignments(ctx, team.Goal, team.Goal.Notes)
	return nil
}

func (m *Manager) snapshotAssignments(ctx context.Context, current *goal.Goal, ids []string) {
	if current.State == "done" || current.State == "candidate" {
		current.Assignments = nil
	}
	for _, id := range ids {
		note, err := m.store.GetNote(ctx, id)
		if err != nil {
			continue
		}
		task, err := m.store.GetTask(ctx, note.TaskID)
		if err != nil || task.Team == nil {
			continue
		}
		team := task.Team
		var tokens int64
		if current.State == "done" || current.State == "candidate" {
			tokens, _ = m.store.ReportedTokens(ctx, task.ID)
		}
		current.Assignments = append(current.Assignments, goal.Assignment{
			ID: id, TaskID: task.ID, Title: note.Title, Role: orName(team.RoleName, task.Agent),
			Tier: team.Tier, Reason: team.RouteReason, Model: orName(team.Selection.Model, task.Model),
			ReviewOf: team.ReviewOf, Reworks: note.Round, Outcome: note.Outcome, Tokens: tokens,
		})
	}
}

func (m *Manager) advanceGoal(ctx context.Context, team *store.Team, started, applied, problems []string) {
	if !team.Goal.Open() {
		return
	}
	progress := goal.Progress{Started: started, Applied: len(applied) > 0, Waiting: len(team.Questions)+len(team.Inbox)+len(team.Signals) > 0}
	m.snapshotAssignments(ctx, team.Goal, started)
	if len(problems) > 0 {
		progress.Problem = clip(problems[0], 150)
	}
	if !progress.Waiting {
		notes, err := m.store.OpenNotes(ctx)
		progress.Unavailable = err != nil
		progress.Waiting = slices.ContainsFunc(notes, func(note store.Note) bool {
			return note.State == store.NoteRunning || note.State == store.NoteNeedsUser
		})
	}
	if team.Goal.Advance(progress) {
		team.Signals = append(team.Signals, "目标尚未交付。检查已完成事项并推进下一步；如已达标，请单独提交 finish。")
	}
}
func (m *Manager) ControlGoal(ctx context.Context, id, command string) error {
	m.teamMu.Lock()
	defer m.teamMu.Unlock()
	main, ok := m.Main(ctx)
	if !ok || main.Team.Retired || !main.Team.Goal.Unsettled() || main.Team.Goal.ID != id {
		return errors.New("目标已变化，请刷新")
	}
	team := main.Team
	if err := team.Goal.Control(command, mainBusy(main)); err != nil {
		return err
	}
	switch command {
	case "resume":
		team.Signals = append(team.Signals, "用户恢复了目标。先核对已有产物和便签，再继续。")
	case "end":
		team.Signals, team.ActionErrors = nil, nil
	}
	if err := m.setTeam(ctx, main.ID, *team); err != nil {
		return err
	}
	if command == "resume" {
		return m.deliver(ctx, main)
	}
	return nil
}

func (m *Manager) IntegrateGoal(ctx context.Context, id, winner string, receipt goal.Receipt) error {
	m.teamMu.Lock()
	defer m.teamMu.Unlock()
	main, ok := m.Main(ctx)
	if !ok || main.Team.Retired || mainBusy(main) {
		return errors.New("主会话已变化或仍在运行")
	}
	team := *main.Team
	if err := team.Goal.Integrate(id, winner, receipt); err != nil {
		return err
	}
	if err := m.setTeam(ctx, main.ID, team); err != nil {
		return err
	}
	event := map[string]any{"goal": team.Goal}
	m.learnGoal(ctx, team.Goal, event)
	_, _ = m.store.AppendTaskEvent(ctx, main.ID, EvActions, event, time.Now())
	return nil
}
