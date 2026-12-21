package work

import (
	"context"
	"errors"
	"strings"
	"time"

	"github.com/yintamaa/life-agent/internal/store"
)

type AssistantInput struct {
	Integration bool               `json:"require_integration"`
	GoalMode    string             `json:"goal_mode"`
	GoalLimit   int                `json:"goal_limit"`
	Text        string             `json:"text"`
	Choice      *store.ModelChoice `json:"choice"`
	Runtime     string             `json:"runtime"`
	SwitchFrom  string             `json:"switch_from"`
	Mode        string             `json:"mode"`
	MainID      string             `json:"main_id"`
	Ticket      string             `json:"ticket"`
	Question    string             `json:"question"`
}

func (m *Manager) InputTicket(main store.Task) string {
	if (!isMain(main) && !ordinaryTask(main)) || main.Status != store.TaskRunning || main.PendingApprovals != 0 {
		return ""
	}
	l, _ := m.link(main.Node)
	if local, ok := l.(LocalLink); ok {
		return local.N.InputTicket(main.ID)
	}
	return ""
}

func (m *Manager) AssistantMessage(ctx context.Context, in AssistantInput) (store.Task, error) {
	text := strings.TrimSpace(in.Text)
	if text == "" {
		return store.Task{}, errors.New("说点什么吧")
	}
	if in.Mode == "" || in.Mode == "new_topic" {
		in.Text = text
		return m.askMessage(ctx, in)
	}
	if in.SwitchFrom != "" || in.Question != "" || in.GoalMode != "" {
		return store.Task{}, errors.New("请单独切换或回复问题")
	}
	main, ok := m.Main(ctx)
	if !ok || main.ID != in.MainID || main.Team.Retired || main.Runtime != in.Runtime {
		return main, errors.New("会话已变化，请刷新")
	}
	switch in.Mode {
	case "steer":
		// Never hold the team lock across native I/O, never retry ambiguous input.
		l, _ := m.link(main.Node)
		local, ok := l.(LocalLink)
		if !ok || in.Ticket == "" || in.Ticket != m.InputTicket(main) {
			return main, errors.New("本轮无法追加，请选择排队或后台处理")
		}
		ctx, cancel := context.WithTimeout(ctx, 5*time.Second)
		defer cancel()
		if err := local.N.Steer(ctx, main.ID, in.Ticket, text); err != nil {
			return main, err
		}
		c := main.Team.Selection
		_, _ = m.store.AppendTaskEvent(context.WithoutCancel(ctx), main.ID, "user", map[string]any{"text": text, "runtime": main.Runtime, "model": c.Model, "effort": c.EffectiveEffort(), "mode": "steer"}, time.Now())
		return main, nil
	case "background":
		pref := m.assistantPreference(ctx, main.Runtime, in.Choice)
		ctx = context.WithoutCancel(ctx)
		m.teamMu.Lock()
		defer m.teamMu.Unlock()
		cur, ok := m.Main(ctx)
		if !ok || cur.ID != main.ID || cur.Runtime != main.Runtime || cur.Team.Retired || cur.Team.Goal.Unsettled() {
			return main, errors.New("会话已变化，请刷新")
		}
		p, ok := m.preset(cur.Agent)
		if !ok || p.Node != cur.Node || p.Workspace != cur.Workspace {
			return main, errors.New("工作区已变化，请重新选择 Agent")
		}
		choice := cur.Team.Selection
		if in.Choice != nil {
			choice = *in.Choice
		}
		p = m.withRuntime(p, cur.Runtime)
		choice.WorkspaceEffort = pref.forChoice(p, choice)
		if err := m.validateChoice(ctx, choice, p); err != nil {
			return main, err
		}
		msg, id, err := m.startNote(ctx, cur, action{Agent: cur.Agent, Title: clip(text, 25), Instruction: text, DoneWhen: []string{"完成用户的要求并提供可核对的结果"}, direct: true, runtime: cur.Runtime, choice: choice})
		if err != nil {
			return main, err
		}
		_, _ = m.store.AppendTaskEvent(ctx, main.ID, "user", map[string]any{"text": text, "runtime": cur.Runtime, "model": choice.Model, "effort": choice.EffectiveEffort(), "mode": "background"}, time.Now())
		_, _ = m.store.AppendTaskEvent(ctx, main.ID, EvActions, map[string]any{"applied": []string{msg}, "notes": []string{id}}, time.Now())
		return cur, nil
	default:
		return main, errors.New("未知的发送方式")
	}
}
