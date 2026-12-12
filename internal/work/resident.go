package work

import (
	"context"
	"database/sql"
	"errors"

	"github.com/yintamaa/life-agent/internal/store"
)

// Keep the user's message and task history separate from editable standing
// notes. New turns pick up edits even if the CLI reuses a native session.
func withResidentNotes(notes, prompt string) string {
	if notes == "" {
		return prompt
	}
	return "## 常驻 Agent 长期说明（以本轮为准）\n" + notes + "\n\n" + prompt
}

// ResetResident detaches the old session without deleting its history. Both
// browser assignments and direct task continuations must serialize with it.
func (m *Manager) ResetResident(ctx context.Context, id, expected string) (store.Template, error) {
	m.automationMu.Lock()
	defer m.automationMu.Unlock()
	m.inputMu.Lock()
	defer m.inputMu.Unlock()
	t, err := m.store.Template(ctx, id)
	if err != nil {
		return t, err
	}
	if t.Kind != store.Resident || expected == "" || expected != t.TaskID {
		return t, errors.New("会话已变更，请刷新后再操作")
	}
	task, err := m.store.GetTask(ctx, expected)
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return t, err
	}
	if busyStatus(task.Status) {
		return t, errors.New("常驻 Agent 正在执行、等待审批或排队，暂时无法重置")
	}
	t.TaskID, t.BoundConversationID, t.LastError = "", "", ""
	if t.IntervalMinutes > 0 {
		t.Paused, t.NextAt = true, nil
	}
	return t, m.store.SaveTemplate(ctx, t)
}
