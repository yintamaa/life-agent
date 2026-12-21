package goal

import (
	"encoding/json"
	"testing"
)

func TestPolicyRoutes(t *testing.T) {
	policy := Policy{Routine: "small", Complex: "large"}
	for _, sample := range []struct {
		tier, reason, model string
		review, invalid     bool
	}{
		{"", "", "", false, false},
		{"routine", "lookup", "small", false, false},
		{"complex", "tradeoff", "large", false, false},
		{"routine", "", "large", true, false},
		{"routine", " ", "", false, true},
		{"unconfigured", "test", "", false, true},
	} {
		route, err := policy.Select(sample.tier, sample.reason, sample.review)
		if (err != nil) != sample.invalid || route.Model != sample.model {
			t.Fatalf("%+v got %+v %v", sample, route, err)
		}
	}
}

func TestLessonBoundToVerifiedVersion(t *testing.T) {
	current, _ := New("id", "check", "team", 0)
	current.Notes = []string{"job", "old", "new"}
	delivery := Delivery{Evidence: "logs", Winner: "job", LessonReview: "old", Results: []Result{
		{ID: "job", RoleID: "worker", Accepted: true, Version: 2},
		{ID: "old", RoleID: "reviewer", ReviewOf: "job", Accepted: true, ReviewVersion: 1, Lesson: "obsolete"},
		{ID: "new", RoleID: "reviewer", ReviewOf: "job", Accepted: true, ReviewVersion: 2, Lesson: "checked"},
	}}
	if current.Finish(delivery) == nil || current.State != "active" {
		t.Fatal("accepted an obsolete lesson")
	}
	draft := *current
	delivery.LessonReview, delivery.Lesson = "", "rewritten"
	if err := draft.Finish(delivery); err != nil || draft.LessonReview != "" {
		t.Fatal("draft cannot inherit the review")
	}
	delivery.LessonReview = "new"
	if err := current.Finish(delivery); err != nil || current.LessonReview != "new" || current.Lesson != "checked" {
		t.Fatal(current, err)
	}
}

func TestRestoreAndResume(t *testing.T) {
	var current Goal
	if err := json.Unmarshal([]byte(`{"id":"g","mode":"focus","target":"ship","state":"active","turns":2,"limit":3}`), &current); err != nil {
		t.Fatal(err)
	}
	if !current.BeginTurn() || current.Advance(Progress{Started: []string{"one"}}) || current.State != "paused" || len(current.Notes) != 1 {
		t.Fatal(current)
	}
	if current.Control("resume", true) == nil || current.BeginTurn() || current.Control("resume", false) != nil || current.Limit != 9 {
		t.Fatal(current)
	}
	for _, waiting := range []bool{true, false, false} {
		if !current.BeginTurn() {
			t.Fatal(current)
		}
		current.Advance(Progress{Waiting: waiting})
	}
	if current.State != "paused" || current.Finish(Delivery{Evidence: "ok", Lesson: "reuse"}) == nil {
		t.Fatal(current)
	}
}

func TestCompareDistinctCurrentResults(t *testing.T) {
	current, err := New("id", "ship", "compare", 0)
	if err != nil || current.Limit != 12 {
		t.Fatal(err)
	}
	current.Notes = []string{"a", "b", "ra"}
	delivery := Delivery{Winner: "a", Evidence: "ok", Lesson: "reuse", Feedback: "faster", Results: []Result{
		{ID: "a", RoleID: "dev", Version: 1, Accepted: true},
		{ID: "a", RoleID: "dev", Version: 1, Accepted: true},
		{ID: "b", RoleID: "dev", Version: 2, Accepted: true},
		{ID: "ra", ReviewOf: "a", ReviewVersion: 1, Accepted: true},
		{ID: "rb", ReviewOf: "b", ReviewVersion: 2, Accepted: true},
	}}
	if current.Finish(delivery) == nil {
		t.Fatal("foreign review or duplicate candidate accepted")
	}
	current.Notes = append(current.Notes, "rb")
	delivery.Results[2].Version++
	if current.Finish(delivery) == nil {
		t.Fatal("stale review accepted")
	}
	delivery.Results[4].ReviewVersion++
	if err := current.Finish(delivery); err != nil || current.State != "done" || current.Control("resume", false) == nil {
		t.Fatal(err, current)
	}
}

func TestCandidateCannotSelfCertify(t *testing.T) {
	g, _ := New("g", "ship", "team", 10)
	g.Integration = true
	g.Notes = []string{"a", "r"}
	if err := g.Finish(Delivery{Evidence: "reviewed", Lesson: "lesson", Winner: "a", Results: []Result{
		{ID: "a", RoleID: "dev", Version: 3, Accepted: true},
		{ID: "r", RoleID: "reviewer", ReviewOf: "a", ReviewVersion: 3, Accepted: true},
	}}); err != nil || g.State != "candidate" || g.Receipt != nil {
		t.Fatal(g, err)
	}
	r := Receipt{"v1", "session", "reply", "retry"}
	if g.Integrate("old", "a", r) == nil || g.Integrate("g", "b", r) == nil || g.Integrate("g", "a", Receipt{}) == nil || g.Finish(Delivery{}) == nil {
		t.Fatal("invalid completion")
	}
	if err := g.Integrate("g", "a", r); err != nil || g.State != "done" || *g.Receipt != r || g.Integrate("g", "a", r) == nil {
		t.Fatal(g, err)
	}
}

func TestUnsettledCandidate(t *testing.T) {
	g := Goal{State: "candidate"}
	if g.Open() || !g.Unsettled() || g.Control("pause", false) == nil || g.Control("resume", false) == nil || g.Control("end", true) == nil {
		t.Fatal(g)
	}
	if g.Control("end", false) != nil || g.Unsettled() || g.State != "ended" || g.Receipt != nil {
		t.Fatal(g)
	}
}
