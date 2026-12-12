package work

import (
	"context"
	"crypto/rand"
	"database/sql"
	"errors"
	"fmt"
	"log/slog"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/yintamaa/life-agent/internal/store"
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
	if s.Kind != store.Resident && (s.IntervalMinutes != 0 || s.Prompt != "") {
		return errors.New("只有常驻 Agent 能配置定时指令")
	}
	if s.Kind != store.Roster && len(s.Members) > 0 {
		return errors.New("只有团队能配置成员")
	}
	if s.Kind != store.Workflow && (len(s.Steps) > 0 || s.DraftReply) {
		return errors.New("只有工作流能配置步骤")
	}
	switch s.Kind {
	case store.Resident:
		if s.IntervalMinutes != 0 && (s.IntervalMinutes < 5 || s.IntervalMinutes > 43200 || strings.TrimSpace(s.Prompt) == "") {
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
			if step.TeamID != "" {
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
		t = old
	}
	if t.IntervalMinutes != s.IntervalMinutes || t.Prompt != s.Prompt {
		t.Paused, t.LastError, t.NextAt = false, "", nil
		if s.IntervalMinutes != 0 {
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
	if t.Kind != store.Resident || t.IntervalMinutes == 0 {
		return t, errors.New("没有配置定时指令")
	}
	if paused == t.Paused {
		return t, nil
	}
	t.Paused, t.NextAt, t.LastError = paused, nil, ""
	if !paused {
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
			text := req.Instruction
			if req.ConversationID != "" || task.SessionID == "" {
				text, _, err = m.buildPrompt(ctx, req, preset.Instructions)
				if err != nil {
					return store.Task{}, err
				}
			}
			if err := m.continueTurn(ctx, task.ID, req.Instruction, text, &req.ConversationID); err != nil {
				return store.Task{}, err
			}
			return m.store.GetTask(ctx, task.ID)
		}
	}
	t.TaskID = reservedTaskID()
	if err := m.store.SaveTemplate(ctx, *t); err != nil {
		return store.Task{}, err
	}
	task, err := m.Create(ctx, CreateReq{Agent: t.Agent, Title: t.Name, Instruction: req.Instruction, ConversationID: req.ConversationID, ContextMessages: req.ContextMessages, reservedID: t.TaskID})
	if err != nil && task.ID == "" {
		t.TaskID = ""
		if saveErr := m.store.SaveTemplate(ctx, *t); saveErr != nil {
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
	runs, err := m.store.WorkflowRuns(ctx, true)
	if err != nil {
		slog.Warn("list workflows", "err", err)
		return
	}
	for _, run := range runs {
		if ctx.Err() != nil {
			return
		}
		if err := m.advanceWorkflow(ctx, run.ID); err != nil {
			slog.Warn("advance workflow", "id", run.ID, "err", err)
		}
	}
	templates, err := m.store.Templates(ctx)
	if err != nil {
		slog.Warn("list residents", "err", err)
		return
	}
	for _, t := range templates {
		if t.Kind != store.Resident || t.Paused || t.NextAt == nil || t.NextAt.After(now) {
			continue
		}
		if err := m.dueResident(ctx, t.ID, now); err != nil {
			slog.Warn("resident schedule", "id", t.ID, "err", err)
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
	t.NextAt = ptr(now.Add(time.Duration(t.IntervalMinutes) * time.Minute))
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
	_, err = m.runResident(ctx, &t, CreateReq{Instruction: t.Prompt})
	if err != nil {
		t.Paused, t.LastError, t.NextAt = true, err.Error(), nil
		return m.store.SaveTemplate(ctx, t)
	}
	return nil
}

// RecoverLocalAutomation runs once before the in-process node is attached.
// Its in-memory queue cannot have survived a hub restart. Remote nodes may
// still be running and will deliver buffered results, so never touch them.
func (m *Manager) RecoverLocalAutomation(ctx context.Context, local string) error {
	templates, err := m.store.Templates(ctx)
	if err != nil {
		return err
	}
	runs, err := m.store.WorkflowRuns(ctx, true)
	if err != nil {
		return err
	}
	var ids []string
	for _, t := range templates {
		if t.Kind == store.Resident && t.TaskID != "" {
			ids = append(ids, t.TaskID)
		}
	}
	for _, r := range runs {
		step := r.Steps[r.Current]
		ids = append(ids, step.TaskID)
		if step.Roster != nil {
			children, err := m.store.ChildTasks(ctx, step.TaskID)
			if err != nil {
				return err
			}
			for _, kid := range children {
				ids = append(ids, kid.ID)
			}
		}
	}
	for _, id := range ids {
		t, err := m.store.GetTask(ctx, id)
		if errors.Is(err, sql.ErrNoRows) {
			continue
		}
		if err != nil {
			return err
		}
		if t.Node != local || !busyStatus(t.Status) {
			continue
		}
		reason := "hub 重启中断了本机任务，请检查已有产物后再重试"
		if err := m.store.ExpireTaskApprovals(ctx, id); err != nil {
			return err
		}
		if err := m.store.UpdateTask(ctx, id, store.TaskPatch{Status: ptr(store.TaskFailed), Error: &reason, Activity: ptr("")}); err != nil {
			return err
		}
		if _, err := m.store.AppendTaskEvent(ctx, id, "error", map[string]string{"text": reason}, time.Now()); err != nil {
			return err
		}
	}
	return nil
}
