package work

import (
	"context"
	"encoding/json"
	"errors"
	"log/slog"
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
			if err := m.store.SavePendingInput(ctx, id, nil); err != nil {
				return err
			}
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
		if err := m.saveInput(ctx, id, pending); err != nil {
			m.pendingInputs.Delete(id)
			return err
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
	local, ok := localNode(link)
	if !ok || m.TaskControls(ctx, task).Ticket != action.Ticket {
		return errors.New("本轮已变化或无法插话，请核对后再发送")
	}
	ctx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	if err := local.Steer(ctx, id, action.Ticket, text); err != nil {
		return err
	}
	err = m.recordInput(context.WithoutCancel(ctx), task, map[string]any{"text": text, "mode": "steer", "runtime": task.Runtime, "model": task.Model, "effort": orName(task.Effort, task.WorkspaceEffort)})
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
	if m.updating {
		return // The next Hub will dispatch the durable input after reconnect.
	}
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
		} else if _, err := m.link(task.Node); err != nil {
			return // A disconnect before claiming is safe to retry on reconnect.
		} else if err := m.claimInput(ctx, id, pending); err != nil {
			failed.Error = "无法保存待发状态，未自动发送"
		} else if err := m.continueLocked(ctx, id, pending.Text, pending.Text, nil, nil, pending.Effort, &pending.inherited); err == nil {
			if err := m.store.SavePendingInput(context.WithoutCancel(ctx), id, nil); err != nil {
				slog.Error("clear dispatched input", "task", id, "err", err)
			}
			m.pendingInputs.Delete(id)
			return
		} else {
			failed.Error = err.Error()
		}
	}
	if err := m.saveInput(context.WithoutCancel(ctx), id, &failed); err != nil {
		slog.Error("save failed input", "task", id, "err", err)
	}
	m.pendingInputs.Store(id, &failed)
}

type savedInput struct {
	PendingInput
	Inherited string
}

func (m *Manager) saveInput(ctx context.Context, id string, pending *PendingInput) error {
	data, err := json.Marshal(savedInput{*pending, pending.inherited})
	if err != nil {
		return err
	}
	return m.store.SavePendingInput(ctx, id, data)
}

// The next durable state is either sent (row removed), a specific failure,
// or an ambiguous crash. Only a human can authorize another attempt then.
func (m *Manager) claimInput(ctx context.Context, id string, pending *PendingInput) error {
	claimed := *pending
	claimed.Error = "待发消息的发送结果未确认，请先核对会话，避免重复发送"
	return m.saveInput(ctx, id, &claimed)
}

// Restore before accepting connections, so even the first replayed terminal
// event can deliver the pending turn. A prior Hub may have committed that
// terminal event but exited before the follow-up goroutine ran.
func (m *Manager) RestorePendingInputs(ctx context.Context) error {
	rows, err := m.store.PendingInputs(ctx)
	if err != nil {
		return err
	}
	for id, data := range rows {
		var s savedInput
		if err := json.Unmarshal(data, &s); err != nil {
			return err
		}
		s.inherited = s.Inherited
		m.pendingInputs.Store(id, &s.PendingInput)
	}
	return nil
}

func (m *Manager) resumePendingInputs(name string) {
	m.pendingInputs.Range(func(key, value any) bool {
		pending := value.(*PendingInput)
		if pending.Error != "" {
			return true
		}
		id := key.(string)
		t, err := m.store.GetTask(context.Background(), id)
		if err == nil && t.Node == name && !busyStatus(t.Status) {
			m.bg.Go(func() { m.finishInput(id, pending, t.Status) })
		}
		return true
	})
}
