package work

import (
	"context"
	"crypto/rand"
	"database/sql"
	"errors"
	"fmt"
	"log/slog"
	"slices"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/yintamaa/life-agent/internal/store"
	"github.com/yintamaa/life-agent/pkg/roles"
)

func (m *Manager) validateTemplate(s store.TemplateSpec) error {
	if strings.TrimSpace(s.Name) == "" || utf8.RuneCountInString(s.Name) > 64 {
		return errors.New("名称须为 1 到 64 个字符")
	}
	check := func(name string) error {
		if _, ok := m.preset(name); !ok {
			return fmt.Errorf("Agent %q 不存在", name)
		}
		return nil
	}
	if s.IntervalMinutes != 0 {
		if s.Kind != store.Resident && s.Kind != store.Workflow {
			return errors.New("只有常驻 Agent 和工作流能配置定时执行")
		}
		if s.IntervalMinutes < 5 || s.IntervalMinutes > 43200 {
			return errors.New("定时间隔须在 5 到 43200 分钟之间")
		}
	} else if s.Prompt != "" {
		return errors.New("填写定时指令时须设置执行间隔")
	}
	if s.Kind != store.Roster && len(s.Members) > 0 {
		return errors.New("只有团队能配置成员")
	}
	if s.Kind != store.Workflow && (len(s.Steps) > 0 || s.DraftReply) {
		return errors.New("只有工作流能配置步骤")
	}
	if s.AssistantRole != "" && (s.Kind != store.Resident || s.Notes == "" || (s.AssistantRole != roles.Worker && s.AssistantRole != roles.Reviewer)) {
		return errors.New("小刺团队角色须选择执行或复核，并填写常驻 Agent 长期说明")
	}
	if s.Kind != store.Resident && (s.Notes != "" || s.SingleConversation || s.CostLimitUSD != 0) {
		return errors.New("只有常驻 Agent 能配置长期说明、来源限制和会话金额提醒")
	}
	switch s.Kind {
	case store.Resident:
		if utf8.RuneCountInString(s.Notes) > 4000 {
			return errors.New("长期说明最多 4000 字")
		}
		if s.CostLimitUSD < 0 || s.CostLimitUSD > 1000000 {
			return errors.New("会话金额阈值须在 0 至 1000000 美元之间")
		}
		if s.IntervalMinutes != 0 && strings.TrimSpace(s.Prompt) == "" {
			return errors.New("定时执行需填写指令，间隔为 5 到 43200 分钟")
		}
		return check(s.Agent)
	case store.Roster:
		if err := check(s.Agent); err != nil {
			return err
		}
		if len(s.Members) == 0 {
			return errors.New("请至少选择一位执行成员")
		}
		seen := map[string]bool{}
		for _, name := range s.Members {
			if seen[name] {
				return errors.New("团队成员重复")
			}
			if err := check(name); err != nil {
				return err
			}
			seen[name] = true
		}
	case store.Workflow:
		if s.Agent != "" || len(s.Steps) < 1 || len(s.Steps) > 20 {
			return errors.New("工作流需要 1 到 20 个步骤，每步指定 Agent 或团队")
		}
		for i, step := range s.Steps {
			if c := step.When; c != nil {
				if c.From < 1 || c.From > i || strings.TrimSpace(c.Value) == "" || utf8.RuneCountInString(c.Value) > 512 {
					return fmt.Errorf("第 %d 步需要引用前面的步骤，并填写 1 至 512 字的条件", i+1)
				}
				switch c.Op {
				case "contains", "not_contains", "equals", "not_equals":
				default:
					return fmt.Errorf("第 %d 步条件无效", i+1)
				}
			}
			if len(step.Parallel) > 0 {
				if step.Agent != "" || step.TeamID != "" || len(step.Parallel) < 2 || len(step.Parallel) > m.Team.maxSubtasks() {
					return fmt.Errorf("第 %d 步并行执行需要 2 到 %d 个分支，不能同时指定团队或单人执行", i+1, m.Team.maxSubtasks())
				}
				if s.DraftReply && i == len(s.Steps)-1 {
					return errors.New("起草回复需要最后一步由单个 Agent 或团队汇总")
				}
				for j, branch := range step.Parallel {
					if err := check(branch.Agent); err != nil {
						return err
					}
					if strings.TrimSpace(branch.Instruction) == "" {
						return fmt.Errorf("第 %d 步的分支 %d 缺少指令", i+1, j+1)
					}
				}
			} else if step.TeamID != "" {
				if step.Agent != "" {
					return fmt.Errorf("第 %d 步不能同时指定 Agent 和团队", i+1)
				}
			} else if err := check(step.Agent); err != nil {
				return err
			}
			if strings.TrimSpace(step.Instruction) == "" {
				return fmt.Errorf("第 %d 步缺少指令", i+1)
			}
		}
	default:
		return errors.New("未知配置类型")
	}
	return nil
}

func (m *Manager) SaveTemplate(ctx context.Context, id string, s store.TemplateSpec) (store.Template, error) {
	m.automationMu.Lock()
	defer m.automationMu.Unlock()
	s.Name = strings.TrimSpace(s.Name)
	s.Notes = strings.TrimSpace(s.Notes)
	if err := m.validateTemplate(s); err != nil {
		return store.Template{}, err
	}
	if s.Kind == store.Workflow {
		if _, err := m.workflowSteps(ctx, s.Steps); err != nil {
			return store.Template{}, err
		}
	}
	t := store.Template{ID: rand.Text()}
	if id != "" {
		old, err := m.store.Template(ctx, id)
		if err != nil {
			return t, err
		}
		if old.Kind != s.Kind || old.Kind == store.Resident && old.Agent != s.Agent {
			return t, errors.New("不能更换类型或常驻会话的 Agent")
		}
		if old.TaskID != "" && s.SingleConversation != old.SingleConversation {
			return t, errors.New("请先重置会话，再修改常驻 Agent 的来源限制")
		}
		t = old
	}
	// An unavailable role must remain editable (including stopping a schedule).
	// Recheck the live node when assigning a new read-only responsibility.
	if s.AssistantRole == roles.Reviewer && t.AssistantRole != roles.Reviewer &&
		!slices.ContainsFunc(m.Agents(ctx), func(a AgentStatus) bool { return a.Name == s.Agent && a.CanReview }) {
		return store.Template{}, errors.New("当前预设无法执行只读复核，请选择支持只读复核的在线预设")
	}
	if t.IntervalMinutes != s.IntervalMinutes || t.Prompt != s.Prompt {
		t.NextAt = nil
		if s.IntervalMinutes == 0 || t.IntervalMinutes == 0 {
			t.Paused, t.LastError = false, ""
		}
		if s.IntervalMinutes != 0 && !t.Paused {
			if t.IntervalMinutes == 0 {
				if err := m.acknowledgeScheduleFailure(ctx, &t); err != nil {
					return t, err
				}
			}
			t.NextAt = ptr(time.Now().Add(time.Duration(s.IntervalMinutes) * time.Minute))
		}
	}
	t.TemplateSpec = s
	return t, m.store.SaveTemplate(ctx, t)
}

func (m *Manager) DeleteTemplate(ctx context.Context, id string) error {
	m.automationMu.Lock()
	defer m.automationMu.Unlock()
	templates, err := m.store.Templates(ctx)
	if err != nil {
		return err
	}
	for _, t := range templates {
		for _, step := range t.Steps {
			if step.TeamID == id {
				return fmt.Errorf("工作流「%s」仍在使用此团队，请先修改工作流", t.Name)
			}
		}
	}
	return m.store.DeleteTemplate(ctx, id)
}

func (m *Manager) SetSchedulePaused(ctx context.Context, id string, paused bool) (store.Template, error) {
	m.automationMu.Lock()
	defer m.automationMu.Unlock()
	t, err := m.store.Template(ctx, id)
	if err != nil {
		return t, err
	}
	if t.IntervalMinutes == 0 {
		return t, errors.New("没有配置定时指令")
	}
	if paused == t.Paused {
		return t, nil
	}
	t.Paused, t.NextAt, t.LastError = paused, nil, ""
	if !paused {
		if err := m.acknowledgeScheduleFailure(ctx, &t); err != nil {
			return t, err
		}
		t.NextAt = ptr(time.Now().Add(time.Duration(t.IntervalMinutes)*time.Minute + time.Millisecond))
	}
	return t, m.store.SaveTemplate(ctx, t)
}

func (m *Manager) resident(ctx context.Context, req CreateReq) (store.Task, error) {
	if req.Team || req.TeamID != "" || req.Agent != "" || req.OutsideID != "" || req.ResumeOriginal || strings.TrimSpace(req.Instruction) == "" {
		return store.Task{}, errors.New("请单独指定常驻 Agent 和指令")
	}
	m.automationMu.Lock()
	defer m.automationMu.Unlock()
	t, err := m.store.Template(ctx, req.ResidentID)
	if err != nil {
		return store.Task{}, err
	}
	if t.Kind != store.Resident {
		return store.Task{}, errors.New("不是常驻 Agent")
	}
	return m.runResident(ctx, &t, req)
}

// A resident is a durable session, not a continuously billed CLI process.
// Idle agents use no node slot. Closed sessions start a fresh generation.
func (m *Manager) runResident(ctx context.Context, t *store.Template, req CreateReq) (store.Task, error) {
	preset, ok := m.preset(t.Agent)
	if !ok {
		return store.Task{}, errors.New("常驻 Agent 对应的预设已删除")
	}
	if t.TaskID != "" {
		task, err := m.store.GetTask(ctx, t.TaskID)
		if err != nil && !errors.Is(err, sql.ErrNoRows) {
			return store.Task{}, err
		}
		if err == nil && task.Status != store.TaskDone {
			if task.Agent != t.Agent || task.Node != preset.Node || task.Workspace != preset.Workspace || task.Runtime != preset.Runtime {
				return store.Task{}, errors.New("预设环境已变更，请先关闭旧任务")
			}
			if busyStatus(task.Status) {
				return store.Task{}, errors.New("常驻 Agent 正忙，请等待当前轮结束")
			}
			fromChat := t.SingleConversation && req.ConversationID != ""
			if fromChat && t.BoundConversationID != "" && t.BoundConversationID != req.ConversationID {
				return store.Task{}, errors.New("此常驻 Agent 已绑定其他会话，请换用其他 Agent 或先重置会话")
			}
			text := req.Instruction
			if req.ConversationID != "" || task.SessionID == "" {
				text, _, err = m.buildPrompt(ctx, req, preset.Instructions)
				if err != nil {
					return store.Task{}, err
				}
			}
			binding := fromChat && t.BoundConversationID == ""
			if binding {
				t.BoundConversationID = req.ConversationID
				if err := m.store.SaveTemplate(ctx, *t); err != nil {
					return store.Task{}, err
				}
			}
			var effort *string
			if req.Effort != "" {
				effort = &req.Effort
			}
			// A scheduled turn must not reuse the last manual workspace choice.
			var inherited string
			if !req.Automatic {
				inherited = m.taskPreference(ctx, task, effort)
			}
			if err := m.continueInput(ctx, task.ID, req.Instruction, text, &req.ConversationID, &req.Automatic, effort, &inherited); err != nil {
				// A rejected first assignment (e.g. budget or offline node)
				// must not permanently claim the resident's chat binding.
				if binding {
					t.BoundConversationID = ""
					err = errors.Join(err, m.store.SaveTemplate(context.WithoutCancel(ctx), *t))
				}
				return store.Task{}, err
			}
			return m.store.GetTask(ctx, task.ID)
		}
	}
	t.TaskID = reservedTaskID()
	t.BoundConversationID = ""
	if t.SingleConversation {
		t.BoundConversationID = req.ConversationID
	}
	if err := m.store.SaveTemplate(ctx, *t); err != nil {
		return store.Task{}, err
	}
	task, err := m.create(ctx, CreateReq{
		ResidentID: t.ID, reservedID: t.TaskID, residentNotes: t.Notes,
		Automatic: req.Automatic, Agent: t.Agent, Title: t.Name, Effort: req.Effort,
		Instruction: req.Instruction, ConversationID: req.ConversationID, ContextMessages: req.ContextMessages,
	})
	if err != nil && task.ID == "" {
		t.TaskID, t.BoundConversationID = "", ""
		if saveErr := m.store.SaveTemplate(context.WithoutCancel(ctx), *t); saveErr != nil {
			return task, errors.Join(err, saveErr)
		}
	}
	return task, err
}

// RunAutomation reconciles durable workflow progress and due resident turns.
// A ticker also covers results restored by a node after the hub restarted.
func (m *Manager) RunAutomation(ctx context.Context) {
	tick := time.NewTicker(3 * time.Second)
	defer tick.Stop()
	for {
		m.tickAutomation(ctx, time.Now())
		select {
		case <-ctx.Done():
			return
		case <-tick.C:
		}
	}
}

func (m *Manager) tickAutomation(ctx context.Context, now time.Time) {
	stops, err := m.store.OwnerStops(ctx)
	if err != nil {
		slog.Warn("list owner stops", "err", err)
		return
	}
	for _, r := range stops {
		action := ""
		switch r.State {
		case store.RunWaiting, store.RunRunning, store.RunFailed:
			action = "cancel"
		case store.RunDraft:
			action = "discard"
		}
		if action != "" {
			if _, err := m.WorkflowAction(ctx, r.ID, action, r.Revision); err != nil {
				slog.Warn("stop owner command", "err", err)
				continue
			}
		}
		if err := m.store.ClearOwnerStop(ctx, r.ID); err != nil {
			slog.Warn("clear owner stop", "err", err)
		}
	}
	runs, err := m.store.WorkflowRuns(ctx, true)
	if err != nil {
		slog.Warn("list workflows", "err", err)
		return
	}
	for _, run := range runs {
		if ctx.Err() != nil {
			return
		}
		if run.Delivery != nil {
			m.queueDelivery(ctx, run)
			continue
		}
		if run.Pack != nil && !run.Pack.Plan.Example && run.Pack.Plan.Steps[run.Current].Provider != nativeDraft {
			m.queuePack(ctx, run)
			continue
		}
		if err := m.advanceWorkflow(ctx, run.ID); err != nil {
			slog.Warn("advance workflow", "id", run.ID, "err", err)
		}
	}
	templates, err := m.store.Templates(ctx)
	if err != nil {
		slog.Warn("list schedules", "err", err)
		return
	}
	for _, t := range templates {
		if t.Paused || t.NextAt == nil || t.NextAt.After(now) {
			continue
		}
		due := m.dueResident
		if t.Kind == store.Workflow {
			due = m.dueWorkflow
		}
		if err := due(ctx, t.ID, now); err != nil {
			slog.Warn("automation schedule", "id", t.ID, "err", err)
		}
	}
}

func (m *Manager) dueResident(ctx context.Context, id string, now time.Time) error {
	m.automationMu.Lock()
	defer m.automationMu.Unlock()
	t, err := m.store.Template(ctx, id)
	if err != nil {
		return err
	}
	if t.Paused || t.NextAt == nil || t.NextAt.After(now) {
		return nil
	}
	// A manual resume acknowledges older failures.
	since := t.NextAt.Add(-time.Duration(t.IntervalMinutes) * time.Minute)
	// Advance before dispatch. Skip missed intervals instead of replaying them.
	t.NextAt = nextDeadline(t, now)
	if err := m.store.SaveTemplate(ctx, t); err != nil {
		return err
	}
	if t.TaskID != "" {
		task, err := m.store.GetTask(ctx, t.TaskID)
		if err != nil && !errors.Is(err, sql.ErrNoRows) {
			return err
		}
		if busyStatus(task.Status) {
			return nil
		}
		if (task.Status == store.TaskFailed || task.Status == store.TaskCanceled) && task.UpdatedAt.UnixMilli() >= since.UnixMilli() {
			t.Paused, t.LastError, t.NextAt = true, "上轮失败或取消，已暂停定时执行", nil
			return m.store.SaveTemplate(ctx, t)
		}
	}
	_, err = m.runResident(ctx, &t, CreateReq{Automatic: true, Instruction: t.Prompt})
	if err != nil {
		t.Paused, t.LastError, t.NextAt = true, err.Error(), nil
		return m.store.SaveTemplate(ctx, t)
	}
	return nil
}

// RecoverLocalAutomation runs once when the in-process node is attached.
// Its in-memory queue cannot have survived a hub restart. Remote nodes may
// still be running and will deliver buffered results, so never touch them.
func (m *Manager) RecoverLocalAutomation(ctx context.Context, local string) error {
	ids, err := m.store.BusyOnNode(ctx, local)
	if err != nil {
		return err
	}
	for id := range ids {
		t, err := m.store.GetTask(ctx, id)
		if err != nil {
			return err
		}
		if resumed, err := m.recoverInterrupted(ctx, t); err != nil {
			return err
		} else if resumed {
			continue
		}
		// Standalone teams have no workflow run to enumerate. Include both
		// leads and children; leave ordinary tasks and 小刺 to their owners.
		if t.Team == nil || (t.Team.Role != store.TeamLead && t.Team.Role != store.TeamSub) {
			active, err := m.store.WorkflowOwnsTask(ctx, id)
			if err != nil {
				return err
			}
			if !active {
				resident, err := m.store.ResidentForTask(ctx, id)
				if err != nil {
					return err
				}
				if resident == nil {
					continue
				}
			}
		}
		reason := "hub 重启中断了本机任务，请检查已有产物后再重试"
		_, err = m.store.CommitReceipt(ctx, store.TaskReceipt{
			TaskID: id, Type: "error", Payload: map[string]string{"text": reason}, At: time.Now(), EndTurn: true,
			Patch: &store.TaskPatch{Status: ptr(store.TaskFailed), Error: &reason, Activity: ptr("")},
		})
		if err != nil {
			return err
		}
	}
	return nil
}

// PrepareHubUpgrade guards only operations running in the Hub itself.
// The independent Node can be busy, including waiting for an approval.
func (m *Manager) PrepareHubUpgrade(ready func() error) error {
	if !m.automationMu.TryLock() {
		return errors.New("工作台正在调度任务，请稍后重试")
	}
	defer m.automationMu.Unlock()
	if !m.inputMu.TryLock() {
		return errors.New("工作台正在处理会话输入，请稍后重试")
	}
	defer m.inputMu.Unlock()
	if len(m.delivery.active) != 0 || len(m.packs.active) != 0 {
		return errors.New("工作台正在执行交付或插件步骤，请在本步骤结束后重试")
	}
	if err := ready(); err != nil {
		return err
	}
	m.updating = true
	return nil
}
