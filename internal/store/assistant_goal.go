package store

type AssistantGoal struct {
	ID       string   `json:"id"`
	Mode     string   `json:"mode"`
	Target   string   `json:"target"`
	State    string   `json:"state"`
	Reason   string   `json:"reason,omitempty"`
	Turns    int      `json:"turns"`
	Limit    int      `json:"limit"`
	Idle     int      `json:"idle,omitempty"`
	Notes    []string `json:"notes,omitempty"`
	Evidence string   `json:"evidence,omitempty"`
	Lesson   string   `json:"lesson,omitempty"`
	Winner   string   `json:"winner,omitempty"`
}

func (goal *AssistantGoal) Open() bool {
	return goal != nil && (goal.State == "active" || goal.State == "paused")
}
