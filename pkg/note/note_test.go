package note

import (
	"encoding/json"
	"strings"
	"testing"
)

func TestDraftAndTurn(t *testing.T) {
	draft := Draft{Title: strings.Repeat("测", 31), Instruction: "  执行  ", DoneWhen: []string{" ", " 验证 "}}
	current, err := New(draft)
	if err != nil || current.State != Running || len([]rune(current.Title)) != 30 || current.Instruction != "执行" || len(current.DoneWhen) != 1 || current.DoneWhen[0] != "验证" {
		t.Fatal(current, err)
	}
	draft.DoneWhen = []string{" "}
	if _, err := New(draft); err == nil {
		t.Fatal("empty criteria")
	}
	for status, state := range map[string]string{"idle": Review, "failed": Review, "cancelled": NeedsUser, "done": Closed} {
		patch, changed := current.AfterTurn(status, "失败")
		if !changed || *patch.State != state {
			t.Fatal(status, patch)
		}
		saved := current
		saved.State = state
		if _, repeated := saved.AfterTurn(status, ""); repeated {
			t.Fatal("applied twice", status)
		}
	}
	if _, changed := current.AfterTurn("queued", ""); changed {
		t.Fatal("queued work treated as complete")
	}
}

func TestReworkAndUserDecision(t *testing.T) {
	current := Note{State: Review}
	decision := Decision{Verdict: "rework", MaxRework: 1, Feedback: "重试"}
	first, err := current.Decide(decision)
	if err != nil || *first.Round != 1 || *first.State != Running || current.Round != 0 {
		t.Fatal(first, err)
	}
	current.Round = *first.Round
	second, err := current.Decide(decision)
	if err != nil || *second.State != NeedsUser || *second.Round != 2 {
		t.Fatal(second, err)
	}
	current.State = *second.State
	if _, err := current.Decide(Decision{Verdict: Cancelled}); err == nil {
		t.Fatal("automated decision overrode user")
	}
	if _, err := current.Decide(Decision{Verdict: Accepted, User: true, Busy: true}); err == nil {
		t.Fatal("accepted running work")
	}
	closed, err := current.Decide(Decision{Verdict: Accepted, User: true})
	if err != nil || *closed.State != Closed || *closed.Outcome != Accepted || closed.Checks != nil {
		t.Fatal(closed, err)
	}
	current.State = Closed
	if _, err := current.Resume(); err == nil {
		t.Fatal("resumed closed work")
	}
}

func TestStoredNoteEvidence(t *testing.T) {
	var current Note
	if err := json.Unmarshal([]byte(`{"id":"n","main_id":"main","task_id":"task","state":"review","done_when":["test"],"round":1}`), &current); err != nil {
		t.Fatal(err)
	}
	if current.MainID != "main" || current.TaskID != "task" || current.Round != 1 {
		t.Fatal(current)
	}
	decision := Decision{Verdict: Accepted, RequireEvidence: true, Successful: true, Checks: []Check{{Criterion: "test", Met: true}}}
	if _, err := current.Decide(decision); err == nil {
		t.Fatal("accepted without evidence")
	}
	decision.Checks[0].Evidence = "passed"
	patch, err := current.Decide(decision)
	if err != nil || current.Verified() {
		t.Fatal(current, err)
	}
	current.State, current.Outcome, current.Checks = *patch.State, *patch.Outcome, *patch.Checks
	if !current.Verified() {
		t.Fatal(current)
	}
}

func TestAlignChecks(t *testing.T) {
	n := Note{Title: "x", DoneWhen: []string{"a", "b"}}
	if _, err := n.AlignChecks(nil); err == nil {
		t.Fatal("no checks")
	}
	if _, err := n.AlignChecks([]Check{{Criterion: "a", Met: true}}); err == nil {
		t.Fatal("too few")
	}
	if _, err := n.AlignChecks([]Check{{Criterion: "a", Met: false}, {Criterion: "a", Met: true}}); err == nil {
		t.Fatal("duplicate must not mask an unmet criterion")
	}
	got, err := n.AlignChecks([]Check{{Criterion: "b", Met: true}, {Criterion: "a", Met: false}})
	if err != nil || got[0].Criterion != "a" || got[0].Met || got[1].Criterion != "b" {
		t.Fatalf("exact wording reorders: %+v %v", got, err)
	}
	got, err = n.AlignChecks([]Check{{Criterion: "第一条", Met: true}, {Criterion: "第二条", Met: true}})
	if err != nil || got[0].Criterion != "a" || got[1].Criterion != "b" {
		t.Fatalf("paraphrase aligns by order: %+v %v", got, err)
	}
}
