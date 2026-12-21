package workflow

import "time"

const (
	Resident     = "resident"
	Roster       = "team"
	Workflow     = "workflow"
	RunRunning   = "running"
	RunWaiting   = "waiting"
	RunFailed    = "failed"
	RunDone      = "done"
	RunCancelled = "cancelled"
	RunDraft     = "draft"
	RunSending   = "sending"
	RunSent      = "sent"
	RunUncertain = "uncertain"
)

// Conditions read a previously frozen result. From is one-based, matching
// the step numbers in the editor. No arbitrary expressions are evaluated.
type Condition struct {
	From  int    `json:"from"`
	Op    string `json:"op"`
	Value string `json:"value"`
}

type Branch struct {
	Agent       string `json:"agent"`
	Instruction string `json:"instruction"`
}

type BranchResult struct {
	TaskID    string   `json:"task_id,omitempty"`
	Previous  []string `json:"previous,omitempty"`
	Done      bool     `json:"done,omitempty"`
	Output    string   `json:"output,omitempty"`
	Error     string   `json:"error,omitempty"`
	Truncated bool     `json:"truncated,omitempty"`
}

type Step struct {
	When        *Condition `json:"when,omitempty"`
	Parallel    []Branch   `json:"parallel,omitempty"`
	TeamID      string     `json:"team_id,omitempty"`
	Agent       string     `json:"agent"`
	Instruction string     `json:"instruction"`
	Confirm     bool       `json:"confirm,omitempty"`
}

type TemplateSpec struct {
	AssistantRole      string   `json:"assistant_role,omitempty"`
	Notes              string   `json:"notes,omitempty"`
	SingleConversation bool     `json:"single_conversation,omitempty"`
	CostLimitUSD       float64  `json:"cost_limit_usd,omitempty"`
	DraftReply         bool     `json:"draft_reply,omitempty"`
	Kind               string   `json:"kind"`
	Name               string   `json:"name"`
	Agent              string   `json:"agent,omitempty"` // resident preset or team lead
	Members            []string `json:"members,omitempty"`
	Steps              []Step   `json:"steps,omitempty"`
	IntervalMinutes    int      `json:"interval_minutes,omitempty"`
	Prompt             string   `json:"prompt,omitempty"`
}

type Template struct {
	TemplateSpec
	ID string `json:"id"`
	// Server-managed state. Never taken from a client request.
	BoundConversationID string     `json:"bound_conversation_id,omitempty"`
	LastScheduledID     string     `json:"last_scheduled_id,omitempty"`
	SkippedTicks        int        `json:"skipped_ticks,omitempty"`
	TaskID              string     `json:"task_id,omitempty"`
	Paused              bool       `json:"paused,omitempty"`
	NextAt              *time.Time `json:"next_at,omitempty"`
	LastError           string     `json:"last_error,omitempty"`
}

type RunStep struct {
	Fields    map[string]string `json:"fields,omitempty"`
	Skipped   string            `json:"skipped,omitempty"`
	Truncated bool              `json:"truncated,omitempty"`
	Branches  []BranchResult    `json:"branches,omitempty"`
	Roster    *Template         `json:"roster,omitempty"`
	Step
	TaskID   string   `json:"task_id,omitempty"`
	Previous []string `json:"previous,omitempty"`
	// Frozen output for downstream steps, even if the task is continued later.
	Output string `json:"output,omitempty"`
}

type Run[Delivery, MessageTrigger any] struct {
	Pack        *PackRun   `json:"pack,omitempty"`
	Delivery    *Delivery  `json:"delivery,omitempty"`
	ScheduledAt *time.Time `json:"scheduled_at,omitempty"`
	// Derived for history views, including leads outside the recent task list.
	TeamPhase      string          `json:"team_phase,omitempty"`
	Trigger        *MessageTrigger `json:"trigger,omitempty"`
	DraftReply     bool            `json:"draft_reply,omitempty"`
	Reply          string          `json:"reply,omitempty"`
	ID             string          `json:"id"`
	TemplateID     string          `json:"template_id"`
	Name           string          `json:"name"`
	Instruction    string          `json:"instruction"`
	ConversationID string          `json:"conversation_id,omitempty"`
	Steps          []RunStep       `json:"steps"`
	Current        int             `json:"current"`
	State          string          `json:"state"`
	Error          string          `json:"error,omitempty"`
	Revision       int             `json:"revision"`
	CreatedAt      time.Time       `json:"created_at"`
	UpdatedAt      time.Time       `json:"updated_at"`
}
