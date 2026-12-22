package workflow

import "slices"

// RosterTarget is the team shown at submission. The stored roster, never this
// snapshot, determines who can be dispatched.
type RosterTarget struct {
	Agent   string   `json:"agent"`
	Members []string `json:"members"`
}

func (target RosterTarget) Matches(t Template) bool {
	return t.Kind == Roster && target.Agent == t.Agent && slices.Equal(target.Members, t.Members)
}
