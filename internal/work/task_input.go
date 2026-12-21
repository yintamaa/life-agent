package work

import (
	"context"
	"errors"
	"strings"
	"time"

	"github.com/yintamaa/life-agent/internal/node"
	"github.com/yintamaa/life-agent/internal/store"
	"github.com/yintamaa/life-agent/pkg/agent"
)

type PendingInput struct {
	inherited string  // workspace level captured at enqueue, not a session override
	ID        string  `json:"id"`
	Text      string  `json:"text"`
	Effort    *string `json:"effort,omitempty"`
	Error     string  `json:"error,omitempty"`
}

type TaskControls struct {
	Ticket  string        `json:"ticket,omitempty"`
	Queue   bool          `json:"queue"`
	Pending *PendingInput `json:"pending,omitempty"`
}

type TaskAction struct {
	Mode   string     `json:"mode"`
	Ticket string     `json:"ticket"`
	TurnAt *time.Time `json:"turn_at"`
	Text   string     `json:"text"`
	Effort *string    `json:"effort"`
}

func ordinaryTask(task store.Task) bool {
	return task.Team == nil && task.ParentID == "" && !task.Automatic && !strings.HasPrefix(task.ID, "delivery-")
}

func (m *Manager) TaskControls(ctx context.Context, task store.Task) TaskControls {
	var controls TaskControls
	if value, ok := m.pendingInputs.Load(task.ID); ok {
		controls.Pending = value.(*PendingInput)
	}
	if !ordinaryTask(task) || task.PendingApprovals != 0 || (task.Status != store.TaskRunning && task.Status != store.TaskQueued) {
		return controls
	}
	if owned, err := m.store.WorkflowOwnsTask(ctx, task.ID); err != nil || owned {
		return controls
	}
	if restricted, err := m.store.IsReadOnlyTask(ctx, task.ID); err != nil || restricted {
		return controls
	}
	controls.Queue = true
	if resident, err := m.store.ResidentForTask(ctx, task.ID); err != nil || resident != nil {
		return controls
	}
	controls.Ticket = m.InputTicket(task)
	return controls
}

func (m *Manager) TaskAction(ctx context.Context, id string, action TaskAction) error {
	if action.Mode == "withdraw" {
		m.inputMu.Lock()
		defer m.inputMu.Unlock()
		if value, ok := m.pendingInputs.Load(id); ok && value.(*PendingInput).ID == action.Ticket {
			m.pendingInputs.Delete(id)
			return nil
		}
		return errors.New("待发消息已变化，请刷新核对")
	}
	text := strings.TrimSpace(action.Text)
	if text == "" {
		return errors.New("请输入消息")
	}
	if action.Mode == "queue" {
		initial, err := m.store.GetTask(ctx, id)
		if err != nil || !ordinaryTask(initial) {
			return errors.New("会话状态已变化，请刷新后再发送")
		}
		inherited := m.taskPreference(ctx, initial, action.Effort)
		m.inputMu.Lock()
		defer m.inputMu.Unlock()
		pending := &PendingInput{ID: agent.NewSessionID(), Text: text, Effort: action.Effort, inherited: inherited}
		if _, loaded := m.pendingInputs.LoadOrStore(id, pending); loaded {
			return errors.New("已有一条待发消息，请先撤回或等待发送")
		}
		task, err := m.store.GetTask(ctx, id)
		if err != nil || !m.TaskControls(ctx, task).Queue || !sameTurn(task.TurnAt, action.TurnAt) {
			m.pendingInputs.Delete(id)
			return errors.New("会话状态已变化，请刷新后再发送")
		}
		return nil
	}
	if action.Mode != "steer" || action.Effort != nil || action.Ticket == "" {
		return errors.New("本轮追加只能使用当前模型和思考等级")
	}
	task, err := m.store.GetTask(ctx, id)
	if err != nil {
		return err
	}
	link, _ := m.link(task.Node)
	local, ok := link.(LocalLink)
	if !ok || m.TaskControls(ctx, task).Ticket != action.Ticket {
		return errors.New("本轮已变化或无法插话，请核对后再发送")
	}
	ctx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	if err := local.N.Steer(ctx, id, action.Ticket, text); err != nil {
		return err
	}
	_, err = m.store.AppendTaskEvent(context.WithoutCancel(ctx), id, "user", map[string]string{"text": text, "mode": "steer", "runtime": task.Runtime, "model": task.Model, "effort": orName(task.Effort, task.WorkspaceEffort)}, time.Now())
	if err != nil {
		return errors.New("已追加，但记录保存失败，请勿重发")
	}
	return nil
}

func sameTurn(left, right *time.Time) bool {
	if left == nil || right == nil {
		return left == right
	}
	return left.Equal(*right)
}

func (m *Manager) finishInput(id string, pending *PendingInput, state string) {
	m.inputMu.Lock()
	defer m.inputMu.Unlock()
	if value, _ := m.pendingInputs.Load(id); value != pending || pending.Error != "" {
		return
	}
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	task, err := m.store.GetTask(ctx, id)
	failed := *pending
	failed.Error = "本轮未正常结束，未自动发送"
	if state == node.StateIdle && err == nil && task.Status == store.TaskIdle && ordinaryTask(task) {
		if task.SessionID == "" {
			failed.Error = "没有收到会话编号，未自动发送"
		} else if err := m.continueLocked(ctx, id, pending.Text, pending.Text, nil, nil, pending.Effort, &pending.inherited); err == nil {
			m.pendingInputs.Delete(id)
			return
		} else {
			failed.Error = err.Error()
		}
	}
	m.pendingInputs.Store(id, &failed)
}
