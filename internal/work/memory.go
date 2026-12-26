package work

import (
	"context"
	"encoding/json"
	"log/slog"
	"path/filepath"
	"strings"
	"time"

	"github.com/yintamaa/life-agent/internal/node"
	"github.com/yintamaa/life-agent/internal/store"
	"github.com/yintamaa/life-agent/pkg/memory"
)

// Use the configured root, not the per-turn worktree or a directory mentioned
// by a model. If the node cannot identify it, only private recall is possible.
func (m *Manager) memoryWorkspace(ctx context.Context, t store.Task) memory.Workspace {
	link, err := m.link(t.Node)
	if err != nil {
		return memory.Workspace{}
	}
	var out memory.Workspace
	for _, ws := range link.Info(ctx).Workspaces {
		if ws.Name == t.Workspace && ws.Path != "" {
			if out.Key != "" {
				return memory.Workspace{}
			}
			out = memory.NewWorkspace(t.Node, ws.Name, filepath.Clean(ws.Path))
		}
	}
	return out
}

// A "user" event can also be a timer, a delegated instruction or an imported
// chat. Call only for a direct workbench input, before adding any context.
func (m *Manager) learnInput(ctx context.Context, t store.Task, text string, event map[string]any) {
	if t.ConversationID != "" || t.Automatic || t.ParentID != "" {
		return
	}
	ws := m.memoryWorkspace(ctx, t)
	change, ok := memory.Capture(text, ws, isMain(t))
	var r store.MemoryReceipt
	var err error
	if ok {
		r, err = m.store.Learn(ctx, t.ID, change)
	} else if isMain(t) && !t.Team.Goal.Open() {
		r, err = m.store.ObserveStyle(ctx, t.ID, text)
	} else if t.Team == nil {
		r, err = m.store.ObserveProjectStyle(ctx, t.ID, text, ws)
	}
	if err != nil {
		slog.Warn("memory update failed", "err", err)
		r = store.MemoryReceipt{Action: "failed"}
	}
	if r.Action != "" {
		event["memory"] = r
	}
}

func (m *Manager) recordInput(ctx context.Context, t store.Task, event map[string]any) error {
	text, _ := event["text"].(string)
	m.learnInput(ctx, t, text, event)
	_, err := m.store.AppendTaskEvent(ctx, t.ID, "user", event, time.Now())
	return err
}

// Treat a preference declaration as conversation. A second copy in an
// agent-managed file would survive the user's undo in the workbench.
const memoryNotice = "工作台负责处理记忆，是否保存以界面回执为准。若用户仅在说明、纠正或撤回长期偏好，只需简短回应，勿调用工具、派活、修改项目文件、写入其他记忆或设置定时任务，不要要求再次确认。用户另有实际工作请求时仍须完成。"

func describeMemoryTurn(turn *node.TurnReq, r store.MemoryReceipt) {
	note := memoryNotice
	switch r.Action {
	case "paused":
		note += "本次自动记忆已暂停，这条没有保存。请直接说明这件事，不能承诺以后沿用。"
	case "failed", "missing", "ambiguous":
		note += "这次未能完成记忆变更，请说明没有更改，不承诺已保存或忘记。"
	case "forgotten":
		note += "这条自动记忆已归档。"
	case "saved", "replaced", "unchanged", "inferred":
		if r.WithQuestion {
			note += "偏好已单独处理。直接完成本轮问题或请求，不把回答缩成确认。"
		} else if r.Shared {
			note += "工作台已将这条约定保存在当前工作区。不要说成全局偏好。"
		} else {
			note += "工作台已记住，仅供小刺在相应范围参考。"
		}
	default:
		note += "没有可核实的单条保存结果，不要声称已保存。"
	}
	turn.Prompt += "\n\n## 工作台记忆处理\n" + note
	if turn.Chat != nil {
		turn.Chat.Instructions += "\n" + note
	}
}

// The first turn has its receipt in hand. Follow-ups may be queued before
// their prompt is built. Use only a matching latest input, never today's
// switch state to guess what happened when a previous turn was submitted.
func (m *Manager) mainMemoryReceipt(ctx context.Context, t store.Task, text string) store.MemoryReceipt {
	if len(t.Team.Inbox) > 0 || len(t.Team.InFlightInbox) != 1 {
		return store.MemoryReceipt{}
	}
	events, err := m.store.RecentDialogue(ctx, t.ID)
	if err != nil || len(events) == 0 {
		return store.MemoryReceipt{}
	}
	e := events[len(events)-1]
	var input struct {
		Text, Mode string
		Memory     store.MemoryReceipt
	}
	if e.Type != "user" || json.Unmarshal(e.Payload, &input) != nil || input.Text != text || input.Mode != "" {
		return store.MemoryReceipt{}
	}
	return input.Memory
}

// The same delivery path is used for all runtimes. A delegated instruction
// cannot introduce a project or select the private assistant's memories.
func (m *Manager) prepareMemory(ctx context.Context, t store.Task, turn *node.TurnReq, text string, event map[string]any) {
	if t.Automatic || t.ConversationID != "" {
		return
	}
	if t.ParentID != "" {
		parent, err := m.store.GetTask(ctx, t.ParentID)
		if err != nil || parent.ConversationID != "" || parent.Automatic {
			return
		}
	}
	main := isMain(t)
	receipt, handled := event["memory"].(store.MemoryReceipt)
	if main {
		text = strings.Join(t.Team.InFlightInbox, " ")
		if t.Team.Priorities.Active != nil {
			// A quoted message is not a request for personal background.
			text, _, _ = strings.Cut(text, "\n\n")
		}
	}
	ws := m.memoryWorkspace(ctx, t)
	// Later main turns were recorded when queued. A stand-alone edit like
	// “把标题改成红色” is not a memory request unless a matching rule existed.
	if main && t.Team.Priorities.Active == nil && !handled && len(t.Team.InFlightInbox) == 1 {
		c, ok := memory.Capture(text, ws, true)
		handled = ok && !c.ExistingOnly
		if ok {
			receipt = m.mainMemoryReceipt(ctx, t, text)
			handled = handled || receipt.Action != ""
		}
	}
	if handled && (main || t.Team == nil) {
		describeMemoryTurn(turn, receipt)
	}
	plan := memory.PlanFor(text, ws, !main)
	if len(plan.Projects) == 0 {
		return
	}
	budget := 9600
	if !main {
		budget = 3600
	}
	if turn.Chat != nil {
		budget = 2200
	}
	selected, err := m.store.MemoryContext(ctx, text, plan, budget)
	if err != nil {
		slog.Warn("memory selection failed", "err", err)
		return
	}
	if selected.Text == "" {
		return
	}
	format := selected.ResponseInstructions()
	turn.Prompt = selected.Text + "\n" + format + turn.Prompt
	if turn.Chat != nil {
		turn.Chat.Instructions += format
		turn.Chat.Prompt = selected.Text + "\n" + turn.Chat.Prompt
	}
	// These IDs describe prepared input, never an assertion of model usage.
	_, _ = m.store.AppendTaskEvent(ctx, t.ID, "memory_context", map[string]any{"included": selected.Included}, time.Now())
}

// Only a finished goal with a positively reviewed lesson for the winning
// revision qualifies. Candidate integrations and raw worker reports stay out.
func (m *Manager) learnGoal(ctx context.Context, g *store.AssistantGoal, event map[string]any) {
	if g == nil || g.State != "done" || g.LessonReview == "" || g.Winner == "" {
		return
	}
	winner, err := m.store.GetNote(ctx, g.Winner)
	if err != nil || !winner.Verified() {
		return
	}
	task, err := m.store.GetTask(ctx, winner.TaskID)
	if err != nil || task.Automatic || task.ConversationID != "" {
		return
	}
	review, err := m.store.GetNote(ctx, g.LessonReview)
	if err != nil || !review.Verified() {
		return
	}
	check, err := m.store.GetTask(ctx, review.TaskID)
	if err != nil || confirmedLesson(check) != g.Lesson || check.Team.ReviewOf != g.Winner {
		return
	}
	seq, err := m.store.LastEventSeq(ctx, task.ID, "result")
	if err != nil || seq <= 0 || seq != check.Team.ReviewResult {
		return
	}
	change, ok := memory.ReviewedLesson(g.Lesson, m.memoryWorkspace(ctx, task))
	if !ok {
		return
	}
	r, err := m.store.Learn(ctx, task.ID, change)
	if err != nil {
		slog.Warn("reviewed lesson could not be saved", "err", err)
		r = store.MemoryReceipt{Action: "failed"}
	}
	if r.Action != "" {
		event["memory"] = r
	}
}
