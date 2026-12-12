package work

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"strings"

	"github.com/yintamaa/life-agent/internal/store"
)

func skipReason(r *store.WorkflowRun, c store.Condition) string {
	if c.From < 1 || c.From > r.Current {
		return "引用步骤不可用"
	}
	source := r.Steps[c.From-1]
	if source.Skipped != "" {
		return fmt.Sprintf("引用的第 %d 步已跳过", c.From)
	}
	// Negative tests on incomplete data could erroneously authorize a step.
	if source.Truncated || strings.TrimSpace(source.Output) == "" {
		return fmt.Sprintf("第 %d 步结果为空或已截断，无法判断", c.From)
	}
	// The joined display text includes Agent names and branch headings.
	// Neither those labels nor a missing branch answer are evidence.
	output := source.Output
	if len(source.Parallel) > 0 {
		if len(source.Branches) != len(source.Parallel) {
			return fmt.Sprintf("第 %d 步缺少分支结果，无法判断", c.From)
		}
		parts := make([]string, len(source.Branches))
		for i, b := range source.Branches {
			if !b.Done || b.Truncated || strings.TrimSpace(b.Output) == "" {
				return fmt.Sprintf("第 %d 步的分支 %d 结果不完整，无法判断", c.From, i+1)
			}
			parts[i] = strings.TrimSpace(b.Output)
		}
		output = strings.Join(parts, "\n")
	}
	text, value := strings.ToLower(strings.TrimSpace(output)), strings.ToLower(strings.TrimSpace(c.Value))
	var ok bool
	switch c.Op {
	case "contains":
		ok = strings.Contains(text, value)
	case "not_contains":
		ok = !strings.Contains(text, value)
	case "equals":
		ok = text == value
	case "not_equals":
		ok = text != value
	}
	if ok {
		return ""
	}
	return fmt.Sprintf("第 %d 步的结果不满足条件", c.From)
}

func reserveStep(step *store.RunStep) {
	if len(step.Parallel) == 0 {
		step.TaskID = reservedTaskID()
		return
	}
	if len(step.Branches) == 0 {
		step.Branches = make([]store.BranchResult, len(step.Parallel))
	}
	for i := range step.Branches {
		b := &step.Branches[i]
		if b.Done {
			continue
		}
		if b.TaskID != "" {
			b.Previous = append(b.Previous, b.TaskID)
		}
		*b = store.BranchResult{TaskID: reservedTaskID(), Previous: b.Previous}
	}
}

// All branch IDs are durable before any node is contacted. RunTurn queues
// asynchronously; the node retains responsibility for actual concurrency.
func (m *Manager) advanceParallel(ctx context.Context, r *store.WorkflowRun) error {
	step := &r.Steps[r.Current]
	if len(step.Parallel) != len(step.Branches) {
		return errors.New("并行步骤与预留任务数量不一致")
	}
	changed, busy, failed := false, false, 0
	for i, branch := range step.Parallel {
		result := &step.Branches[i]
		if result.Done {
			continue
		}
		if result.Error != "" {
			failed++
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
				failed++
				changed = true
			} else {
				busy = true
			}
			continue
		}
		if err != nil {
			return err
		}
		if busyStatus(task.Status) {
			busy = true
			continue
		}
		changed = true
		if task.Status != store.TaskIdle || task.Error != "" {
			result.Error = orName(task.Error, "分支未正常结束")
			failed++
			continue
		}
		result.Done = true
		result.Output = task.Result
		// Fair allocation prevents an early verbose result starving later branches.
		if chars, limit := []rune(task.Result), 12000/len(step.Parallel); len(chars) > limit {
			result.Truncated = true
			result.Output = string(chars[:limit]) + "\n[分支结果已截断，完整内容见任务]"
		}
	}
	if busy {
		if changed {
			return m.store.SaveRun(ctx, r)
		}
		return nil
	}
	if failed > 0 {
		r.State, r.Error = store.RunFailed, fmt.Sprintf("%d 个并行分支未完成，重试将保留成功分支", failed)
		return m.store.SaveRun(ctx, r)
	}
	var joined strings.Builder
	for i, b := range step.Branches {
		fmt.Fprintf(&joined, "### 分支 %d · %s\n%s\n", i+1, step.Parallel[i].Agent, b.Output)
		step.Truncated = step.Truncated || b.Truncated
	}
	step.Output = joined.String()
	r.Current++
	return m.prepareStep(ctx, r)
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
