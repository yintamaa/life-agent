package node

import (
	"context"
	"errors"
	"slices"

	"github.com/yintamaa/life-agent/internal/node/persona"
)

// thread/read exposes future settings, not in-flight overrides. Keep only
// the change acknowledged for this live turn on this connection.
type ThreadEffort struct {
	Model         string   `json:"model"`
	Thread        string   `json:"thread"`
	Levels        []string `json:"levels"`
	TurnSwitching *bool    `json:"turn_switching,omitempty"`
	AppliedTurn   string   `json:"applied_turn,omitempty"`
	AppliedEffort string   `json:"applied_effort,omitempty"`
}

func (c *codexClient) effort(ctx context.Context) (*ThreadEffort, error) {
	catalog, err := listCodexModels(func(method string, params, result any) error {
		return c.call(ctx, method, params, result)
	})
	if err != nil {
		return nil, errors.New("无法读取原窗口的模型目录，请检查 Codex 版本或重试")
	}
	thread, err := persona.Call(c.call).Read(ctx, c.id, false)
	if err != nil {
		return nil, err
	}
	v := &ThreadEffort{Model: thread.Model, Thread: thread.ReasoningEffort,
		TurnSwitching: persona.Call(c.call).TurnSwitching(ctx, c.id)}
	for _, m := range catalog.Models {
		if m.ID == v.Model {
			v.Levels = m.Efforts
			break
		}
	}
	j := c.join
	j.mu.Lock()
	defer j.mu.Unlock()
	if j.closed {
		return nil, errors.New("会话已关闭")
	}
	if j.native.appliedTurn != "" && j.native.appliedTurn == j.native.Turn {
		v.AppliedTurn, v.AppliedEffort = j.native.appliedTurn, j.native.appliedEffort
	}
	return v, nil
}

func (c *codexClient) updateEffort(ctx context.Context, r ControlRequest) error {
	if r.Effort == "" || r.Model == "" || r.Text != "" || len(r.Images) != 0 || r.Skill != "" {
		return errors.New("请单独选择思考等级")
	}
	v, err := c.effort(ctx)
	if err != nil {
		return err
	}
	if v.Model != r.Model || v.Thread != r.PreviousEffort || !slices.Contains(v.Levels, r.Effort) {
		return errors.New("模型、等级或可用选项已变化，请刷新后重新选择")
	}
	j := c.join
	j.mu.Lock()
	stale := j.closed || len(j.pending) > 0 || j.native.Turn != "" && j.native.Turn != r.TurnID ||
		r.TurnID != "" && j.native.ended == r.TurnID && r.Action == "turn_effort"
	j.mu.Unlock()
	if stale {
		return errors.New("原轮次或审批状态已变化，请刷新")
	}
	call := persona.Call(c.call)
	if r.Action == "turn_effort" {
		if v.TurnSwitching == nil || !*v.TurnSwitching {
			return errors.New("原窗口未确认支持本轮调整，请重新读取。后续轮次未改变")
		}
		if r.State != OutsideWorking || r.TurnID == "" || call.ActiveTurn(ctx, c.id) != r.TurnID {
			return errors.New("本轮已经结束或尚未同步，请刷新后重试")
		}
	}
	if err := call.SetEffort(ctx, c.id, r.TurnID, r.Action, r.Effort); err != nil {
		return err
	}
	j.mu.Lock()
	defer j.mu.Unlock()
	if r.Action == "turn_effort" && j.native.Turn == r.TurnID {
		j.native.appliedTurn, j.native.appliedEffort = r.TurnID, r.Effort
	}
	j.native.SettingsRevision++
	return nil
}
