package work

import (
	"context"
	"database/sql"
	"errors"
	"fmt"

	"github.com/yintamaa/life-agent/internal/store"
)

// All branch IDs are durable before any node is contacted. RunTurn queues
// asynchronously; the node retains responsibility for actual concurrency.
func (m *Manager) advanceParallel(ctx context.Context, r *store.WorkflowRun) error {
	step := &r.Steps[r.Current]
	if len(step.Parallel) != len(step.Branches) {
		return errors.New("并行步骤与预留任务数量不一致")
	}
	changed := false
	for i, branch := range step.Parallel {
		result := &step.Branches[i]
		if result.Done || result.Error != "" {
			continue
		}
		task, err := m.store.GetTask(ctx, result.TaskID)
		if errors.Is(err, sql.ErrNoRows) {
			prompt := fmt.Sprintf("并行分支 %d/%d · %s\n本分支只负责：%s", i+1, len(step.Parallel), step.Instruction, branch.Instruction)
			task, err = m.createStepTask(ctx, r, branch.Agent, prompt, result.TaskID)
			if err != nil {
				if task.ID == "" {
					result.TaskID = ""
				}
				result.Error = err.Error()
				changed = true
			}
			continue
		}
		if err != nil {
			return err
		}
		if busyStatus(task.Status) {
			continue
		}
		changed = true
		if task.Status != store.TaskIdle || task.Error != "" {
			result.Error = orName(task.Error, "分支未正常结束")
			continue
		}
		step.CompleteBranch(i, task.Result)
	}
	if r.Join() {
		return m.prepareStep(ctx, r)
	}
	if changed || r.State == store.RunFailed {
		return m.store.SaveRun(ctx, r)
	}
	return nil
}

func (m *Manager) stopParallel(ctx context.Context, r *store.WorkflowRun) error {
	r.State = store.RunCancelled
	// Stop filling reservations even if cancellation of an offline task fails.
	if err := m.store.SaveRun(ctx, r); err != nil {
		return err
	}
	var failures []error
	for _, b := range r.Steps[r.Current].Branches {
		if b.TaskID == "" || b.Done || b.Error != "" {
			continue
		}
		task, err := m.store.GetTask(ctx, b.TaskID)
		if errors.Is(err, sql.ErrNoRows) {
			continue
		}
		if err == nil && busyStatus(task.Status) {
			err = m.Cancel(ctx, b.TaskID)
		}
		if err != nil {
			failures = append(failures, fmt.Errorf("%s: %w", b.TaskID, err))
		}
	}
	if len(failures) == 0 {
		return nil
	}
	r.Error = "已停止后续步骤，部分分支取消失败：" + errors.Join(failures...).Error()
	return m.store.SaveRun(ctx, r)
}
