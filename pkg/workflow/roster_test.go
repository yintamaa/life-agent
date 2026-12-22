package workflow

import "testing"

func TestRosterTargetMatchesShownTeam(t *testing.T) {
	target := RosterTarget{Agent: "lead", Members: []string{"dev", "check"}}
	for _, tc := range []struct {
		kind, agent string
		members     []string
		match       bool
	}{
		{Roster, "lead", []string{"dev", "check"}, true},
		{Roster, "changed", []string{"dev", "check"}, false},
		{Roster, "lead", []string{"check", "dev"}, false},
		{Roster, "lead", []string{"dev"}, false},
		{Resident, "lead", []string{"dev", "check"}, false},
	} {
		got := target.Matches(Template{TemplateSpec: TemplateSpec{Kind: tc.kind, Agent: tc.agent, Members: tc.members}})
		if got != tc.match {
			t.Fatal(tc)
		}
	}
}
