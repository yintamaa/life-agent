package work

// Agent teams: a lead agent splits a goal into subtasks, the hub dispatches
// them to agent presets on any node (in parallel), and when the round is
// over the lead gets every result back to summarize — or to plan another
// round. The hub drives the whole loop from task state, so it needs no new
// node protocol, works with any runtime as the lead, and survives restarts.
//
//	lead turn ──► ```team-plan``` ──► plan_ready ──[开始 / auto_start]──► running
//	                                                                       │ subtasks on their nodes
//	done ◄── no plan ◄── summarizing ◄── all subtasks of the round settled ◄┘
//	               └──► new plan ──► plan_ready (next round)

import (
	"context"
	"crypto/rand"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"regexp"
	"slices"
	"strings"
	"time"

	"github.com/yintamaa/life-agent/internal/store"
)

// TeamConfig bounds agent teams (config.yaml `team:`).
type TeamConfig struct {
	Lead        string `yaml:"lead"`         // default lead preset; empty = first available
	MaxSubtasks int    `yaml:"max_subtasks"` // per round, default 6
	MaxRounds   int    `yaml:"max_rounds"`   // default 3
}

func (c TeamConfig) maxSubtasks() int {
	if c.MaxSubtasks <= 0 {
		return 6
	}
	return c.MaxSubtasks
}

func (c TeamConfig) maxRounds() int {
	if c.MaxRounds <= 0 {
		return 3
	}
	return c.MaxRounds
}

// maxPlanFixes: how often the hub sends an invalid plan back to the lead
// before leaving it to the user.
const maxPlanFixes = 2

// Event types on a lead's timeline.
const (
	EvTeamRound   = "team_round"   // a round was dispatched (payload: round, subtasks)
	EvTeamResults = "team_results" // round results handed to the lead (payload: round, text)
)

func (m *Manager) defaultLead(ctx context.Context) (string, error) {
	if m.Team.Lead != "" {
		return m.Team.Lead, nil
	}
	for _, a := range m.Agents(ctx) {
		if a.Available {
			return a.Name, nil
		}
	}
	return "", errors.New("没有可用的 Agent 带队。请到「设置 → AI 工具与项目」检查执行电脑、工作区和工具。")
}

func (m *Manager) leadRounds(req CreateReq) int {
	if p, ok := m.preset(req.Agent); ok && p.SingleReview && req.Automatic && req.roster != nil {
		return 1
	}
	return m.Team.maxRounds()
}

// writeLeadBrief tells the lead who is on the team and how to answer.
func (m *Manager) writeLeadBrief(ctx context.Context, b *strings.Builder, req CreateReq) {
	self, roster := req.Agent, req.roster
	preset, _ := m.preset(self)
	implement := preset.ImplementLead && req.isolated && !req.readOnly && req.Automatic && roster != nil && req.parent == nil && req.ConversationID == ""
	b.WriteString("\n## 你是 Agent 团队的主 Agent\n")
	if implement {
		b.WriteString("你负责实现，成员负责独立评审。先只读调研并派发评审，收到意见后仅按明确实施指令在自己的隔离工作树修改和验证，仅在还有评审轮次时向成员转述实际差异供复核。只读任务不改文件。禁止修改主目录、提交或发布。\n")
	} else {
		b.WriteString("你不亲自完成任务，先用只读方式调研再拆解；你自己不修改文件。\n")
	}
	b.WriteString("\n可用的 Agent：\n")
	if roster != nil {
		fmt.Fprintf(b, "团队「%s」只能向下列成员派活。\n", roster.Name)
	}
	for _, a := range m.Agents(ctx) {
		if roster != nil && !slices.Contains(roster.Members, a.Name) {
			continue
		}
		fmt.Fprintf(b, "- `%s`（%s）：机器 %s，工作区 %s，%s", a.Name, orName(a.Title, a.Name), a.Node, a.Workspace, a.Runtime)
		if a.Name == self {
			b.WriteString("（就是你自己所在的环境）")
		}
		if !a.Available {
			b.WriteString("。当前不可用：" + a.Reason)
		}
		if s := strings.TrimSpace(a.Instructions); s != "" {
			b.WriteString("。设定：" + clip(s, 200))
		}
		b.WriteString("\n")
	}
	fmt.Fprintf(b, `
规则：
- 每个子任务的 instruction 必须自包含：子 Agent 看不到这段对话，也看不到其他子任务；需要的背景、路径、约束都写进去。
- 每个子任务在它所在机器上有自己独立的工作目录（开了 worktree 的工作区会新建分支 life-agent/<子任务 ID>），不要在指示里指定分支名或你自己的路径；子 Agent 会在结果里报告实际的分支和路径。
- 公司代码只能派给能访问对应工作区的 Agent；同一轮的子任务并行执行，彼此不能有依赖。有先后依赖的放到下一轮：本轮结束后你会拿到全部结果，再决定下一轮。
- 每轮最多 %d 个子任务，最多 %d 轮。
- 任务很简单、不值得拆的话，直接回答，不要输出计划。

需要分派时，在回答最后输出一个 team-plan 代码块，内容是 JSON：
`+"```team-plan"+`
{"summary": "一句话说明拆解思路", "subtasks": [{"agent": "Agent 名", "title": "不超过 20 个字", "instruction": "给子 Agent 的完整指示"}]}
`+"```"+`
自动开始已启用时由系统直接分派，否则等待用户确认。
`, m.Team.maxSubtasks(), m.leadRounds(req))
}

func orName(title, name string) string {
	if title != "" {
		return title
	}
	return name
}

var planRe = regexp.MustCompile("(?s)```team-plan[ \\t]*\\r?\\n(.*?)```")

// parsePlan extracts the last ```team-plan block. found=false: no block.
func parsePlan(result string) (plan store.TeamPlan, found bool, err error) {
	all := planRe.FindAllStringSubmatch(result, -1)
	if len(all) == 0 {
		return plan, false, nil
	}
	body := strings.TrimSpace(all[len(all)-1][1])
	if err := json.Unmarshal([]byte(body), &plan); err != nil {
		return plan, true, fmt.Errorf("team-plan 不是合法的 JSON：%v", err)
	}
	return plan, true, nil
}

// validatePlan normalizes titles and lists every problem found.
func (m *Manager) validatePlan(p *store.TeamPlan, members []string, task store.Task) []string {
	if preset, ok := m.preset(task.Agent); ok && preset.SingleReview && task.Automatic && len(members) > 0 && len(p.Subtasks) > 1 {
		return []string{"集中评审仅允许一个子任务"}
	}
	var errs []string
	if len(p.Subtasks) == 0 {
		errs = append(errs, "subtasks 为空")
	}
	if n := m.Team.maxSubtasks(); len(p.Subtasks) > n {
		errs = append(errs, fmt.Sprintf("子任务有 %d 个，每轮最多 %d 个", len(p.Subtasks), n))
	}
	for i := range p.Subtasks {
		s := &p.Subtasks[i]
		s.Agent, s.Instruction, s.Title = strings.TrimSpace(s.Agent), strings.TrimSpace(s.Instruction), strings.TrimSpace(s.Title)
		if len(members) > 0 && !slices.Contains(members, s.Agent) {
			errs = append(errs, fmt.Sprintf("第 %d 个子任务的 agent %q 不在此团队", i+1, s.Agent))
		} else if _, ok := m.preset(s.Agent); !ok {
			errs = append(errs, fmt.Sprintf("第 %d 个子任务的 agent %q 不存在", i+1, s.Agent))
		}
		if s.Instruction == "" {
			errs = append(errs, fmt.Sprintf("第 %d 个子任务没有 instruction", i+1))
		}
		if s.Title == "" {
			s.Title = clip(s.Instruction, 20)
		}
	}
	return errs
}

func (m *Manager) setTeam(ctx context.Context, id string, t store.Team) error {
	t.PendingOutcome = false
	return m.store.UpdateTask(ctx, id, store.TaskPatch{Team: &t})
}

// steerLead: the user is talking to a lead between rounds; its next answer
// may revise the plan.
func (m *Manager) steerLead(ctx context.Context, t store.Task) {
	if t.Team == nil || t.Team.Role != store.TeamLead {
		return
	}
	switch t.Team.Phase {
	case store.PhasePlanReady, store.PhaseDone, store.PhasePlanning:
		tm := *t.Team
		tm.Phase, tm.Fixes = store.PhasePlanning, 0
		_ = m.setTeam(ctx, t.ID, tm)
	}
}

func (m *Manager) cancelChildren(ctx context.Context, t store.Task) error {
	if t.Team == nil || t.Team.Role != store.TeamLead {
		return nil
	}
	kids, err := m.store.ChildTasks(ctx, t.ID)
	if err != nil {
		return err
	}
	var failures []error
	for _, k := range kids {
		if !busyStatus(k.Status) {
			continue
		}
		link, err := m.link(k.Node)
		if err == nil {
			err = link.Cancel(ctx, k.ID)
		}
		if err != nil {
			failures = append(failures, fmt.Errorf("%s: %w", k.ID, err))
		}
	}
	return errors.Join(failures...)
}

// afterTurn advances team state once a task's turn has ended (or a subtask was closed).
func (m *Manager) afterTurn(taskID string) {
	m.teamMu.Lock()
	defer m.teamMu.Unlock()
	ctx := context.Background()
	t, err := m.store.GetTask(ctx, taskID)
	if err != nil || t.Team == nil {
		return
	}
	switch t.Team.Role {
	case store.TeamMain:
		m.afterMainTurn(ctx, t)
		return
	case store.TeamNote:
		m.afterNoteTurn(ctx, t)
		return
	}
	if t.Team.Role == store.TeamSub {
		if err := m.advanceRound(ctx, t.ParentID); err != nil {
			slog.Warn("team: advance round", "lead", t.ParentID, "err", err)
		}
		return
	}
	switch t.Team.Phase {
	case store.PhasePlanning, store.PhaseSummarizing:
		err = m.finishLeadReply(ctx, t)
	case store.PhaseSummaryPending:
		if t.Status == store.TaskIdle && t.Error == "" {
			err = m.summarize(ctx, t)
		}
	}
	if err != nil {
		slog.Warn("team: after lead turn", "lead", t.ID, "err", err)
	}
}

// Apply each committed lead outcome under teamMu. Live notifications and
// restart recovery can race, so both consume the same marker.
func (m *Manager) finishLeadReply(ctx context.Context, t store.Task) error {
	if !t.Team.PendingOutcome || busyStatus(t.Status) {
		return nil
	}
	if t.Status == store.TaskIdle && t.Error == "" {
		return m.absorbPlan(ctx, t)
	}
	tm := *t.Team
	if tm.Phase == store.PhaseSummarizing {
		tm.Phase = store.PhaseSummaryPending
	}
	return m.setTeam(ctx, t.ID, tm)
}

// absorbPlan reads the lead's answer: a valid plan becomes plan_ready (or is
// dispatched right away), an invalid one goes back to the lead, no plan = done.
func (m *Manager) absorbPlan(ctx context.Context, t store.Task) error {
	tm := *t.Team
	plan, found, perr := parsePlan(t.Result)
	if !found {
		if tm.Phase == store.PhasePlanning && tm.Plan != nil && len(tm.Plan.Errors) == 0 {
			tm.Phase = store.PhasePlanReady // the user only asked a question; the plan stands
		} else {
			tm.Phase, tm.Plan = store.PhaseDone, nil
		}
		return m.setTeam(ctx, t.ID, tm)
	}
	var errs []string
	if perr != nil {
		errs = []string{perr.Error()}
	} else {
		errs = m.validatePlan(&plan, tm.Members, t)
	}
	if tm.Round >= tm.MaxRounds && tm.MaxRounds > 0 {
		errs = append(errs, fmt.Sprintf("已经执行了 %d 轮，达到上限，不能再分派", tm.Round))
	}
	if len(errs) > 0 && tm.Fixes < maxPlanFixes && tm.Round < tm.MaxRounds {
		tm.Fixes++
		tm.Phase = store.PhasePlanning
		if err := m.setTeam(ctx, t.ID, tm); err != nil {
			return err
		}
		msg := "你的 team-plan 有问题：\n- " + strings.Join(errs, "\n- ") + "\n请修正后重新输出完整的 team-plan。"
		return m.leadTurn(ctx, t, msg, "user", map[string]string{"text": msg})
	}
	plan.Errors = errs
	tm.Plan, tm.Fixes, tm.PlanID = &plan, 0, rand.Text()
	if len(errs) > 0 {
		tm.Phase = store.PhasePlanReady // shown with its errors; the user steers the lead
		return m.setTeam(ctx, t.ID, tm)
	}
	tm.Phase = store.PhasePlanReady
	if err := m.setTeam(ctx, t.ID, tm); err != nil {
		return err
	}
	if tm.AutoStart {
		t.Team = &tm
		return m.dispatch(ctx, t)
	}
	m.notice(Notice{Kind: "team_plan", TaskID: t.ID, Title: t.Title,
		Body: fmt.Sprintf("第 %d 轮：%d 个子任务待确认。%s", tm.Round+1, len(plan.Subtasks), clip(plan.Summary, 80))})
	return nil
}

// StartTeam dispatches a lead's pending plan (the user tapped 开始).
func (m *Manager) StartTeam(ctx context.Context, leadID string) error {
	return m.StartTeamPlan(ctx, leadID, "")
}

// StartTeamPlan compares the approval with the actual plan under the
// dispatch lock. Older clients may still approve ordinary standalone teams.
func (m *Manager) StartTeamPlan(ctx context.Context, leadID, planID string) error {
	ctx = context.WithoutCancel(ctx) // a dropped request must not abort half a round
	m.teamMu.Lock()
	defer m.teamMu.Unlock()
	t, err := m.store.GetTask(ctx, leadID)
	if err != nil {
		return err
	}
	if t.Team != nil && t.Team.PlanID != planID {
		active, err := m.store.WorkflowOwnsTask(ctx, leadID)
		if err != nil {
			return err
		}
		if active || planID != "" {
			return errors.New("团队计划已更新，请刷新后重新确认")
		}
	}
	return m.dispatch(ctx, t)
}

func (m *Manager) dispatch(ctx context.Context, t store.Task) error {
	if t.Team == nil || t.Team.Role != store.TeamLead {
		return errors.New("不是团队任务")
	}
	tm := *t.Team
	if tm.Phase != store.PhasePlanReady || tm.Plan == nil {
		return errors.New("没有待开始的计划")
	}
	if len(tm.Plan.Errors) > 0 {
		return errors.New("计划有问题，先让主 Agent 修正")
	}
	plan := *tm.Plan
	if problems := m.validatePlan(&plan, tm.Members, t); len(problems) > 0 {
		return errors.New(strings.Join(problems, "，"))
	}
	tm.Round++
	tm.RoundSize = len(plan.Subtasks)
	tm.Phase, tm.Plan, tm.PlanID = store.PhaseRunning, nil, ""
	if err := m.setTeam(ctx, t.ID, tm); err != nil {
		return err
	}
	t.Team = &tm
	_, _ = m.store.AppendTaskEvent(ctx, t.ID, EvTeamRound, map[string]any{"round": tm.Round, "summary": plan.Summary, "subtasks": plan.Subtasks}, time.Now())
	for _, s := range plan.Subtasks {
		_, err := m.Create(ctx, CreateReq{Agent: s.Agent, Title: s.Title, Instruction: s.Instruction, parent: &t, round: tm.Round})
		var unstarted *startError
		if errors.As(err, &unstarted) {
			m.recordUnstarted(ctx, t, tm.Round, s, unstarted.err)
		} else if err != nil {
			slog.Warn("team: subtask failed to start", "lead", t.ID, "agent", s.Agent, "err", err)
		}
	}
	// Every subtask may have failed on the spot.
	return m.advanceRound(ctx, t.ID)
}

// startError: Create rejected the subtask before storing it (e.g. node offline).
type startError struct{ err error }

func (e *startError) Error() string { return e.err.Error() }

// recordUnstarted stores a subtask that never started, so the round (and
// the lead's summary) still accounts for it.
func (m *Manager) recordUnstarted(ctx context.Context, lead store.Task, round int, s store.PlanItem, cause error) {
	p, _ := m.preset(s.Agent)
	t := store.Task{ID: newTaskID(), Title: s.Title, Agent: s.Agent, Instruction: s.Instruction, Status: store.TaskFailed,
		Node: p.Node, Workspace: p.Workspace, Runtime: p.Runtime, Model: p.Model, Error: cause.Error(),
		Automatic: lead.Automatic, ParentID: lead.ID, Team: &store.Team{Role: store.TeamSub, Round: round}}
	if err := m.store.CreateTask(ctx, t); err != nil {
		slog.Warn("team: record unstarted subtask", "lead", lead.ID, "err", err)
		return
	}
	_, _ = m.store.AppendTaskEvent(ctx, t.ID, "user", map[string]string{"text": s.Instruction}, time.Now())
	_, _ = m.store.AppendTaskEvent(ctx, t.ID, "error", map[string]string{"text": "未能启动：" + cause.Error()}, time.Now())
}

func settled(status string) bool {
	switch status {
	case store.TaskIdle, store.TaskFailed, store.TaskCanceled, store.TaskDone:
		return true
	}
	return false
}

// advanceRound summarizes the lead's current round once all its subtasks settled.
func (m *Manager) advanceRound(ctx context.Context, leadID string) error {
	lead, err := m.store.GetTask(ctx, leadID)
	if err != nil {
		return err
	}
	if lead.Team == nil || lead.Team.Phase != store.PhaseRunning {
		return nil
	}
	kids, err := m.roundTasks(ctx, lead)
	if err != nil {
		return err
	}
	for _, k := range kids {
		if !settled(k.Status) {
			return nil
		}
	}
	return m.summarize(ctx, lead)
}

func (m *Manager) roundTasks(ctx context.Context, lead store.Task) ([]store.Task, error) {
	all, err := m.store.ChildTasks(ctx, lead.ID)
	if err != nil {
		return nil, err
	}
	var out []store.Task
	for _, k := range all {
		if k.Team != nil && k.Team.Round == lead.Team.Round {
			out = append(out, k)
		}
	}
	return out, nil
}

var statusLabel = map[string]string{
	store.TaskIdle: "完成", store.TaskDone: "完成（已关闭）", store.TaskFailed: "失败", store.TaskCanceled: "已取消",
}

// summarize hands the round's results to the lead. If the lead is busy or
// its node is offline the round stays summary_pending and is retried when
// the lead's turn ends, its node attaches, or the user taps 汇总.
func (m *Manager) summarize(ctx context.Context, lead store.Task) error {
	kids, err := m.roundTasks(ctx, lead)
	if err != nil {
		return err
	}
	tm := *lead.Team
	var b strings.Builder
	fmt.Fprintf(&b, "## 第 %d 轮子任务已全部结束\n", tm.Round)
	for i, k := range kids {
		fmt.Fprintf(&b, "\n### %d. %s\n- Agent：%s（%s · %s）\n- 状态：%s\n", i+1, k.Title, k.Agent, k.Node, k.Workspace, statusLabel[k.Status])
		if k.Workdir != "" {
			fmt.Fprintf(&b, "- 工作目录：%s\n", k.Workdir)
		}
		if k.Error != "" {
			fmt.Fprintf(&b, "- 错误：%s\n", clip(k.Error, 500))
		}
		if r := strings.TrimSpace(k.Result); r != "" {
			b.WriteString("- 结果：\n" + clipKeepLines(r, 3000) + "\n")
		}
	}
	left := tm.MaxRounds - tm.Round
	b.WriteString("\n## 接下来\n- 目标已经达成：给出最终汇总，包括结论、每个子任务的产物（分支、路径、链接）、还需要用户做什么。不要输出 team-plan。\n")
	if left > 0 {
		fmt.Fprintf(&b, "- 还需要下一轮（修复失败的子任务，或者做依赖本轮结果的工作）：输出新的 team-plan。最多还能再规划 %d 轮。\n", left)
	} else {
		b.WriteString("- 轮数已用完，不能再分派；没完成的部分写进汇总，交给用户处理。\n")
	}
	if lead.Status == store.TaskRunning || lead.Status == store.TaskWaiting || lead.Status == store.TaskQueued {
		tm.Phase = store.PhaseSummaryPending
		return m.setTeam(ctx, lead.ID, tm)
	}
	tm.Phase = store.PhaseSummarizing
	if err := m.setTeam(ctx, lead.ID, tm); err != nil {
		return err
	}
	if err := m.leadTurn(ctx, lead, b.String(), EvTeamResults, map[string]any{"round": tm.Round, "text": b.String()}); err != nil {
		tm.Phase = store.PhaseSummaryPending
		_ = m.setTeam(ctx, lead.ID, tm)
		_, _ = m.store.AppendTaskEvent(ctx, lead.ID, "error", map[string]string{"text": "无法把结果交给主 Agent，节点上线后会自动重试：" + err.Error()}, time.Now())
		return err
	}
	return nil
}

// SummarizeTeam retries handing a finished round to the lead.
func (m *Manager) SummarizeTeam(ctx context.Context, leadID string) error {
	ctx = context.WithoutCancel(ctx)
	m.teamMu.Lock()
	defer m.teamMu.Unlock()
	t, err := m.store.GetTask(ctx, leadID)
	if err != nil {
		return err
	}
	if t.Team == nil || t.Team.Phase != store.PhaseSummaryPending {
		return errors.New("没有等待汇总的结果")
	}
	if t.Status == store.TaskRunning || t.Status == store.TaskWaiting || t.Status == store.TaskQueued {
		return errors.New("主 Agent 正在运行，这一轮结束后会自动汇总")
	}
	return m.summarize(ctx, t)
}

// leadTurn runs a hub-initiated turn in the lead's session.
func (m *Manager) leadTurn(ctx context.Context, lead store.Task, prompt, evType string, payload any) error {
	l, err := m.link(lead.Node)
	if err != nil {
		return err
	}
	if evType != "" {
		_, _ = m.store.AppendTaskEvent(ctx, lead.ID, evType, payload, time.Now())
	}
	if err := m.store.UpdateTask(ctx, lead.ID, store.TaskPatch{Status: ptr(store.TaskQueued), Error: ptr("")}); err != nil {
		return err
	}
	turn := taskTurn(lead, prompt, false)
	m.prepareAssistant(ctx, lead, &turn)
	m.prepareMemory(ctx, lead, &turn, lead.Instruction, false)
	if err := l.RunTurn(ctx, turn); err != nil {
		_ = m.store.UpdateTask(ctx, lead.ID, store.TaskPatch{Status: ptr(lead.Status)})
		return err
	}
	return nil
}

// reconcileTeams catches up on transitions that a restart or an offline
// node interrupted. Runs whenever a node attaches.
func (m *Manager) reconcileTeams() {
	m.teamMu.Lock()
	defer m.teamMu.Unlock()
	ctx := context.Background()
	ts, err := m.store.UnsettledLeads(ctx)
	if err != nil {
		return
	}
	for _, t := range ts {
		if t.Team == nil || t.Team.Role != store.TeamLead {
			continue
		}
		err = nil
		switch t.Team.Phase {
		case store.PhasePlanning, store.PhaseSummarizing:
			err = m.finishLeadReply(ctx, t)
		case store.PhaseRunning:
			if t.Status != store.TaskCanceled {
				err = m.advanceRound(ctx, t.ID)
			}
		case store.PhaseSummaryPending:
			if t.Status == store.TaskIdle && t.Error == "" {
				if _, lerr := m.link(t.Node); lerr == nil {
					err = m.summarize(ctx, t)
				}
			}
		}
		if err != nil {
			slog.Warn("team: reconcile", "lead", t.ID, "err", err)
		}
	}
}

// clipKeepLines clips to n runes without flattening newlines.
func clipKeepLines(s string, n int) string {
	if r := []rune(s); len(r) > n {
		return string(r[:n]) + "\n…（已截断）"
	}
	return s
}
