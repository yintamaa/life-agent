package work

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"time"

	"github.com/yintamaa/life-agent/internal/node"
	"github.com/yintamaa/life-agent/internal/store"
	"github.com/yintamaa/life-agent/pkg/agent"
)

// AttachAfterRestart registers the link before recovery, but does not let the
// team reconciler start fresh work while old turns are still being enumerated.
func (m *Manager) AttachAfterRestart(ctx context.Context, link LocalLink) error {
	m.register(link)
	if err := m.RecoverLocalAutomation(ctx, link.Name()); err != nil {
		return err
	}
	m.resumeTeams()
	return nil
}

// Keep the native thread and turn identity, never replay the original prompt.
// A missing checkpoint is not evidence that a running task was interrupted.
type restartTicket struct {
	Node, Workspace, Runtime, Session, Dir string
	Turn                                   int64
	ReadOnly                               bool
	Pending                                *PendingInput
	Inherited                              string
}

const resumeInstruction = "工作台刚刚重启。请在原会话继续上一轮尚未完成的任务。先核对已有结果、文件和执行记录，只完成剩余步骤。不要重复提交、发送或执行已完成的操作。外部操作结果不明时先核实，无法核实时停下并告知用户。保留原有授权和限制。如果任务已完成，只报告结果。"

func (m *Manager) PauseLocal(ctx context.Context, n *node.Node) error {
	return n.StopForRestart(ctx, func(req node.TurnReq, dir string) error {
		t, err := m.store.GetTask(ctx, req.TaskID)
		if err != nil {
			return err
		}
		if req.Runtime == "t3" {
			return errors.New("T3 停止等待后仍可能在执行，请检查原线程")
		}
		if req.DeliveryDir != "" || t.Node != n.Name() || t.Status != store.TaskRunning ||
			t.PendingApprovals != 0 || t.TurnAt == nil || t.SessionID == "" || t.Workdir != dir ||
			req.Runtime != t.Runtime || req.Workspace != t.Workspace {
			return errors.New("未确认原生会话或仍有待审批操作，请核对原任务")
		}
		ticket := restartTicket{Node: t.Node, Workspace: t.Workspace, Runtime: t.Runtime, Session: t.SessionID, Dir: dir, Turn: t.TurnAt.UnixMilli(), ReadOnly: req.ReadOnly}
		if p, ok := m.pendingInputs.Load(t.ID); ok {
			ticket.Pending = p.(*PendingInput)
			ticket.Inherited = ticket.Pending.inherited
		}
		b, err := json.Marshal(ticket)
		if err != nil {
			return err
		}
		return m.store.SaveRestart(ctx, t.ID, b)
	})
}

func (m *Manager) resumeInterrupted(ctx context.Context, t store.Task, data []byte) error {
	var r restartTicket
	if err := json.Unmarshal(data, &r); err != nil {
		return err
	}
	if t.Status != store.TaskRunning || t.TurnAt == nil || t.TurnAt.UnixMilli() != r.Turn || t.SessionID == "" ||
		t.SessionID != r.Session || t.Node != r.Node || t.Workspace != r.Workspace ||
		t.Workdir != r.Dir || t.Runtime != r.Runtime || t.PendingApprovals != 0 {
		return errors.New("原会话或审批状态已变化")
	}
	link, err := m.link(t.Node)
	if err != nil {
		return err
	}
	local, ok := localNode(link)
	if !ok {
		return errors.New("原内置节点未连接")
	}
	if err := local.CheckResumeDir(t.ID, t.Workspace, r.Dir); err != nil {
		return err
	}
	restricted, err := m.store.IsReadOnlyTask(ctx, t.ID)
	if err != nil {
		return err
	}
	turn := taskTurn(t, resumeInstruction, r.ReadOnly || restricted || t.Team != nil && t.Team.ReviewOf != "")
	if turn.ReadOnly && !supportsReadOnly(t.Runtime) {
		return fmt.Errorf("%s 不支持只读恢复", t.Runtime)
	}
	if r.Pending != nil {
		// Legacy Hubs stored the next input only in the single-use
		// restart ticket. Migrate it before dispatching the resumed turn.
		r.Pending.inherited = r.Inherited
		if err := m.saveInput(ctx, t.ID, r.Pending); err != nil {
			return err
		}
		m.pendingInputs.Store(t.ID, r.Pending)
	}
	if _, err = m.store.AppendTaskEvent(ctx, t.ID, "log", map[string]string{"text": "工作台重启，正在原会话继续上一轮"}, time.Now()); err != nil {
		return err
	}
	return link.RunTurn(ctx, turn)
}

func (m *Manager) recoverInterrupted(ctx context.Context, t store.Task) (bool, error) {
	data, err := m.store.TakeRestart(ctx, t.ID)
	if err != nil || len(data) == 0 {
		return false, err
	}
	if err = m.resumeInterrupted(ctx, t, data); err != nil {
		slog.Warn("local resume failed", "task", t.ID, "err", err)
		err = m.SessionEvent(ctx, t.ID, agent.Event{Type: node.EvState, Text: node.StateFailed, Input: "工作台重启后无法自动继续，请核对原任务：" + err.Error(), At: time.Now()})
	}
	return true, err
}

// Only the dedicated local connection can provide this receipt, and only
// after stopping the runtime. Never trust a remote restart assertion.
func (m *Manager) stoppedReceipt(ctx context.Context, f node.Frame, cursor store.NodeCursor) error {
	t, err := m.store.GetTask(ctx, f.TaskID)
	if err != nil {
		return err
	}
	ev := f.Event
	if ev == nil || t.Node != cursor.Node || t.Runtime == "t3" || t.Status != store.TaskRunning ||
		t.PendingApprovals != 0 || t.TurnAt == nil || t.SessionID == "" || t.Workdir == "" ||
		t.Workdir != ev.Workdir || t.Runtime != ev.Runtime || t.Workspace != ev.Input {
		// Account for the frame. Reconciliation will flag any missing turn.
		return m.store.SetCursor(ctx, "node:"+cursor.Node, cursor.Key, fmt.Sprint(cursor.Seq))
	}
	data, err := json.Marshal(restartTicket{Node: t.Node, Workspace: t.Workspace, Runtime: t.Runtime, Session: t.SessionID,
		Dir: t.Workdir, Turn: t.TurnAt.UnixMilli(), ReadOnly: f.ReadOnly})
	if err != nil {
		return err
	}
	_, err = m.store.CommitReceipt(ctx, store.TaskReceipt{TaskID: t.ID, Type: "log", At: ev.At,
		Payload: map[string]string{"text": "本机执行器已正常停止，等待原线程恢复"}, Cursor: &cursor, Restart: data})
	return err
}
