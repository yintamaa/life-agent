package workflow

import (
	"errors"
	"fmt"
	"strings"
)

func (r *Run[Delivery, Trigger]) SkipReason(c Condition) string {
	if c.From < 1 || c.From > r.Current || c.From > len(r.Steps) {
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

func (step *RunStep) Reserve(nextID func() string) {
	if len(step.Parallel) == 0 {
		step.TaskID = nextID()
		return
	}
	if len(step.Branches) == 0 {
		step.Branches = make([]BranchResult, len(step.Parallel))
	}
	for i := range step.Branches {
		b := &step.Branches[i]
		if b.Done {
			continue
		}
		if b.TaskID != "" {
			b.Previous = append(b.Previous, b.TaskID)
		}
		*b = BranchResult{TaskID: nextID(), Previous: b.Previous}
	}
}

func (r *Run[Delivery, Trigger]) Prepare(nextID func() string) bool {
	if r.Current < 0 || r.Current > len(r.Steps) || (r.State != "" && r.State != RunRunning && r.State != RunWaiting) {
		return false
	}
	for r.Current < len(r.Steps) {
		step := &r.Steps[r.Current]
		if step.TaskID != "" || len(step.Branches) > 0 {
			return false
		}
		if step.When == nil {
			break
		}
		step.Skipped = r.SkipReason(*step.When)
		if step.Skipped == "" {
			break
		}
		r.Current++
	}
	if r.Current == len(r.Steps) {
		r.State = RunDone
		if r.DraftReply && len(r.Steps) > 0 && r.Steps[len(r.Steps)-1].Skipped == "" {
			r.State = RunDraft
		}
		return false
	}
	if r.Steps[r.Current].Confirm {
		r.State = RunWaiting
		return false
	}
	r.start(nextID)
	return true
}

func (r *Run[Delivery, Trigger]) start(nextID func() string) {
	r.Steps[r.Current].Reserve(nextID)
	r.State, r.Error = RunRunning, ""
}

type Effect int

const (
	Persist Effect = iota
	Dispatch
	Stop
)

func (r *Run[Delivery, Trigger]) Action(action string, revision int, nextID func() string) (Effect, error) {
	if r.Revision != revision {
		return Persist, errors.New("工作流已更新，请刷新后再操作")
	}
	if action == "discard" && (r.State == RunDraft || r.State == RunUncertain) {
		r.State, r.Error = RunDone, ""
		return Persist, nil
	}
	if r.Current < 0 || r.Current >= len(r.Steps) {
		return Persist, errors.New("当前步骤不可用")
	}
	switch {
	case action == "confirm" && r.State == RunWaiting:
	case action == "retry" && r.State == RunFailed:
		step := &r.Steps[r.Current]
		if step.TaskID != "" {
			step.Previous = append(step.Previous, step.TaskID)
		}
	case action == "cancel" && (r.State == RunWaiting || r.State == RunRunning || r.State == RunFailed):
		running := r.State == RunRunning
		r.State = RunCancelled
		if running {
			return Stop, nil
		}
		return Persist, nil
	default:
		return Persist, errors.New("当前状态不允许此操作")
	}
	r.start(nextID)
	return Dispatch, nil
}

func (r *Run[Delivery, Trigger]) Complete(output string) {
	step := &r.Steps[r.Current]
	// Keep line breaks in structured outputs and bound downstream context.
	step.Output = output
	if chars := []rune(output); len(chars) > 12000 {
		step.Truncated = true
		step.Output = string(chars[:12000]) + "\n[结果已截断，完整内容见任务]"
	}
	r.Current++
}

func (step *RunStep) CompleteBranch(index int, output string) {
	result := &step.Branches[index]
	result.Done = true
	result.Output = output
	if chars, limit := []rune(output), 12000/len(step.Parallel); len(chars) > limit {
		result.Truncated = true
		result.Output = string(chars[:limit]) + "\n[分支结果已截断，完整内容见任务]"
	}
}

func (r *Run[Delivery, Trigger]) Join() bool {
	if r.State != RunRunning || r.Current < 0 || r.Current >= len(r.Steps) {
		return false
	}
	step := &r.Steps[r.Current]
	if len(step.Parallel) == 0 || len(step.Parallel) != len(step.Branches) {
		return false
	}
	failed := 0
	for _, branch := range step.Branches {
		if branch.Done {
			continue
		}
		if branch.Error == "" {
			return false
		}
		failed++
	}
	if failed > 0 {
		r.State, r.Error = RunFailed, fmt.Sprintf("%d 个并行分支未完成，重试将保留成功分支", failed)
		return false
	}
	var joined strings.Builder
	for i, b := range step.Branches {
		fmt.Fprintf(&joined, "### 分支 %d · %s\n%s\n", i+1, step.Parallel[i].Agent, b.Output)
		step.Truncated = step.Truncated || b.Truncated
	}
	step.Output = joined.String()
	r.Current++
	return true
}
