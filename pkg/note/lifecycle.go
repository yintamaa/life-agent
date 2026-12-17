package note

import (
	"errors"
	"fmt"
	"strings"
)

type Draft struct {
	ID, MainID, Title, Instruction, Agent string
	DoneWhen                              []string
}

func New(draft Draft) (Note, error) {
	current := Note{ID: draft.ID, MainID: draft.MainID, Agent: draft.Agent, State: Running,
		Title: strings.TrimSpace(draft.Title), Instruction: strings.TrimSpace(draft.Instruction)}
	var problems []string
	if current.Title == "" {
		problems = append(problems, "缺 title")
	}
	if current.Instruction == "" {
		problems = append(problems, "缺 instruction")
	}
	for _, criterion := range draft.DoneWhen {
		if text := strings.TrimSpace(criterion); text != "" {
			current.DoneWhen = append(current.DoneWhen, text)
		}
	}
	if len(current.DoneWhen) == 0 || len(current.DoneWhen) > 5 {
		problems = append(problems, "done_when 要有 1～5 条完成标准")
	}
	if len(problems) > 0 {
		return Note{}, errors.New(strings.Join(problems, "；"))
	}
	if title := []rune(current.Title); len(title) > 30 {
		current.Title = string(title[:30])
	}
	return current, nil
}

func clip(text string, limit int) string {
	text = strings.TrimSpace(strings.ReplaceAll(text, "\n", " "))
	if chars := []rune(text); len(chars) > limit {
		return string(chars[:limit]) + "…"
	}
	return text
}

func transition(state, reason string) Patch {
	return Patch{State: &state, Reason: &reason}
}

func closeWith(outcome, reason string) Patch {
	patch := transition(Closed, reason)
	patch.Outcome = &outcome
	return patch
}

func (current Note) Resume() (Patch, error) {
	if current.State == Closed {
		return Patch{}, errors.New("便签已经关了")
	}
	return transition(Running, ""), nil
}

func (current Note) AfterTurn(status, failure string) (Patch, bool) {
	if current.State == Closed || (current.State != Running && status != "done") {
		return Patch{}, false
	}
	switch status {
	case "idle":
		return transition(Review, ""), true
	case "failed":
		return transition(Review, clip(failure, 200)), true
	case "cancelled":
		return transition(NeedsUser, "任务被停止了"), true
	case "done":
		return closeWith(Accepted, "用户在待办里关闭了它"), true
	default:
		return Patch{}, false
	}
}

type Decision struct {
	Verdict, Feedback                       string
	Checks                                  []Check
	User, Busy, RequireEvidence, Successful bool
	MaxRework                               int
}

func complete(checks []Check) bool {
	for _, check := range checks {
		if !check.Met || strings.TrimSpace(check.Evidence) == "" {
			return false
		}
	}
	return len(checks) > 0
}

func (current Note) Verified() bool {
	return current.State == Closed && current.Outcome == Accepted &&
		len(current.Checks) == len(current.DoneWhen) && complete(current.Checks)
}

func (current Note) Decide(decision Decision) (Patch, error) {
	if current.State == Closed {
		return Patch{}, fmt.Errorf("便签「%s」已经关了", current.Title)
	}
	if !decision.User && current.State == NeedsUser {
		return Patch{}, fmt.Errorf("便签「%s」在等用户决定，只有用户能处理它", current.Title)
	}
	checks, err := current.AlignChecks(decision.Checks)
	var patch Patch
	switch decision.Verdict {
	case Accepted:
		if !decision.User {
			if err != nil {
				return Patch{}, err
			}
			for _, check := range checks {
				if !check.Met {
					return Patch{}, fmt.Errorf("「%s」有完成标准没达到（%s），不能通过：要么打回（rework），要么转给用户", current.Title, check.Criterion)
				}
			}
			if decision.RequireEvidence {
				if !decision.Successful || current.State != Review {
					return Patch{}, errors.New("角色便签需要成功回报并逐项验收")
				}
				if !complete(checks) {
					return Patch{}, errors.New("角色便签每项都需要达标且附有证据")
				}
			}
		}
		if decision.Busy {
			return Patch{}, fmt.Errorf("便签「%s」还在做，等它这一轮结束再验收", current.Title)
		}
		patch = closeWith(Accepted, "")
	case "rework":
		if decision.Busy {
			return Patch{}, fmt.Errorf("便签「%s」还在做，等它这一轮结束再打回", current.Title)
		}
		if strings.TrimSpace(decision.Feedback) == "" {
			return Patch{}, errors.New("打回要写 feedback：哪里不达标、怎么改")
		}
		round := current.Round + 1
		reason := clip(decision.Feedback, 200)
		if round > decision.MaxRework {
			patch = transition(NeedsUser, fmt.Sprintf("打回 %d 次仍不达标：%s", current.Round, reason))
		} else {
			patch = transition(Running, reason)
		}
		patch.Round = &round
	case NeedsUser:
		if strings.TrimSpace(decision.Feedback) == "" {
			return Patch{}, errors.New("转给用户要在 feedback 里写清楚需要用户做什么")
		}
		patch = transition(NeedsUser, clip(decision.Feedback, 300))
	case Cancelled:
		patch = closeWith(Cancelled, clip(decision.Feedback, 200))
	default:
		return Patch{}, fmt.Errorf("verdict 只能是 accepted / rework / needs_user / cancelled，收到 %q", decision.Verdict)
	}
	if checks != nil {
		patch.Checks = &checks
	}
	return patch, nil
}
