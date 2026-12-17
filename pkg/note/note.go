package note

import (
	"fmt"
	"strings"
	"time"
)

// Note states.
const (
	Running   = "running"    // the agent is working on it (or waiting on an approval)
	Review    = "review"     // the agent finished a turn; the reviewer has to review it
	NeedsUser = "needs_user" // only the user can move it on
	Closed    = "closed"
)

// Note outcomes (closed notes).
const (
	Accepted  = "accepted"
	Cancelled = "cancelled"
)

// Check is one acceptance criterion as the reviewer judged it in its last review.
type Check struct {
	Criterion string `json:"criterion"`
	Met       bool   `json:"met"`
	Evidence  string `json:"evidence,omitempty"`
}

// Note is one work item of the main session.
type Note struct {
	ID          string     `json:"id"`
	MainID      string     `json:"main_id"`
	TaskID      string     `json:"task_id"`
	Title       string     `json:"title"`
	Instruction string     `json:"instruction"`
	DoneWhen    []string   `json:"done_when"`
	Agent       string     `json:"agent"`
	State       string     `json:"state"`
	Outcome     string     `json:"outcome,omitempty"`
	Round       int        `json:"round"` // reworks so far
	Reason      string     `json:"reason,omitempty"`
	Checks      []Check    `json:"checks"`
	CreatedAt   time.Time  `json:"created_at"`
	UpdatedAt   time.Time  `json:"updated_at"`
	ClosedAt    *time.Time `json:"closed_at,omitempty"`
}

// Patch updates selected fields; nil means unchanged.
type Patch struct {
	MainID, TaskID, State, Outcome, Reason *string
	Round                                  *int
	Checks                                 *[]Check
}

func (n Note) AlignChecks(checks []Check) ([]Check, error) {
	if len(checks) == 0 {
		return nil, fmt.Errorf("要通过「%s」，checks 必须逐条给出每条完成标准的结论和证据", n.Title)
	}
	if len(checks) != len(n.DoneWhen) {
		return checks, fmt.Errorf("「%s」有 %d 条完成标准，checks 给了 %d 条，要按 done_when 的顺序一条对一条", n.Title, len(n.DoneWhen), len(checks))
	}
	byText := map[string]Check{}
	for _, c := range checks {
		k := strings.TrimSpace(c.Criterion)
		if _, dup := byText[k]; dup {
			return checks, fmt.Errorf("「%s」的 checks 里「%s」出现了两次", n.Title, clip(k, 30))
		}
		byText[k] = c
	}
	out := make([]Check, len(n.DoneWhen))
	exact := true
	for i, crit := range n.DoneWhen {
		c, ok := byText[crit]
		if !ok {
			exact = false
			break
		}
		out[i] = c
	}
	if exact {
		return out, nil
	}
	for i := range checks {
		out[i] = checks[i]
		out[i].Criterion = n.DoneWhen[i]
	}
	return out, nil
}
