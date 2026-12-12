package work

import (
	"context"
	"crypto/rand"
	"strings"
	"time"

	"github.com/yintamaa/life-agent/internal/store"
)

// A timer has no IM context. Manual and message-driven runs are independent.
// An unfinished scheduled run owns the slot, including time spent in review.
func (m *Manager) dueWorkflow(ctx context.Context, id string, now time.Time) error {
	m.automationMu.Lock()
	defer m.automationMu.Unlock()
	t, err := m.store.Template(ctx, id)
	if err != nil {
		return err
	}
	if t.Kind != store.Workflow || t.Paused || t.NextAt == nil || t.NextAt.After(now) {
		return nil
	}
	deadline := t.NextAt
	t.NextAt = nextDeadline(t, now)
	pause := func(reason string) error {
		t.Paused, t.NextAt, t.LastError = true, nil, reason
		return m.store.SaveTemplate(ctx, t)
	}
	if t.LastScheduledID != "" {
		prev, err := m.store.WorkflowRun(ctx, t.LastScheduledID)
		if err != nil {
			return err
		}
		switch prev.State {
		case store.RunFailed, store.RunCancelled:
			return pause("上次定时运行失败或已取消，请检查运行记录后恢复")
		case store.RunDone:
		default:
			t.SkippedTicks++
			return m.store.SaveTemplate(ctx, t)
		}
	}
	if err = m.validateTemplate(t.TemplateSpec); err != nil {
		return pause(err.Error())
	}
	steps, err := m.workflowSteps(ctx, t.Steps)
	if err != nil {
		return pause(err.Error())
	}
	r := store.WorkflowRun{
		ID: rand.Text(), TemplateID: t.ID, Name: t.Name, Instruction: strings.TrimSpace(t.Prompt),
		CreatedAt: now, ScheduledAt: deadline, Steps: steps, State: store.RunWaiting,
	}
	if !steps[0].Confirm {
		r.State = store.RunRunning
		reserveStep(&r.Steps[0])
	}
	t.LastScheduledID, t.LastError = r.ID, ""
	ok, err := m.store.CommitScheduledRun(ctx, t, &r)
	if err != nil || !ok || r.State == store.RunWaiting {
		return err
	}
	return m.dispatchStep(ctx, &r)
}

// Keep the configured cadence across ticker jitter and short restarts.
// A long outage triggers a single run, never a burst of catch-up runs.
func nextDeadline(t store.Template, now time.Time) *time.Time {
	interval := time.Duration(t.IntervalMinutes) * time.Minute
	return ptr(now.Add(interval - now.Sub(*t.NextAt)%interval))
}

// A deliberate resume also acknowledges the last failed scheduled run.
// Keep active reservations so toggling the timer cannot duplicate work.
func (m *Manager) acknowledgeScheduleFailure(ctx context.Context, t *store.Template) error {
	if t.Kind != store.Workflow || t.LastScheduledID == "" {
		return nil
	}
	last, err := m.store.WorkflowRun(ctx, t.LastScheduledID)
	if err != nil {
		return err
	}
	if last.State == store.RunFailed || last.State == store.RunCancelled {
		t.LastScheduledID = ""
	}
	return nil
}
