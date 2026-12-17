package workflow

import (
	"encoding/json"
	"strconv"
	"strings"
	"testing"
)

func TestResumeAndRetry(t *testing.T) {
	var run Run[struct{}, struct{}]
	if err := json.Unmarshal([]byte(`{"state":"waiting","revision":3,"steps":[{"confirm":true,"parallel":[{"agent":"one"},{"agent":"two"}]}]}`), &run); err != nil {
		t.Fatal(err)
	}
	count := 0
	next := func() string { count++; return strconv.Itoa(count) }
	if run.Prepare(next) || count != 0 {
		t.Fatal(run)
	}
	if _, err := run.Action("confirm", 2, next); err == nil || count != 0 {
		t.Fatal("stale confirmation")
	}
	if effect, err := run.Action("confirm", 3, next); err != nil || effect != Dispatch || run.Prepare(next) || count != 2 {
		t.Fatal(run, err)
	}
	step := &run.Steps[0]
	step.Branches[1].Error = "offline"
	if run.Join() || run.State != RunRunning {
		t.Fatal("unfinished branch")
	}
	step.CompleteBranch(0, "ok")
	if run.Join() || run.State != RunFailed {
		t.Fatal(run)
	}
	if effect, err := run.Action("retry", 3, next); err != nil || effect != Dispatch || count != 3 || step.Branches[0].TaskID != "1" || step.Branches[1].Previous[0] != "2" {
		t.Fatal(run, err)
	}
	step.CompleteBranch(1, "done")
	if !run.Join() || run.Prepare(next) || run.State != RunDone || !strings.Contains(step.Output, "ok") {
		t.Fatal(run)
	}
}

func TestIncompleteOutputCannotAuthorizeDraft(t *testing.T) {
	run := Run[struct{}, struct{}]{DraftReply: true, Steps: []RunStep{{}, {Step: Step{When: &Condition{From: 1, Op: "not_contains", Value: "stop"}}}}}
	next := func() string { return "task" }
	if !run.Prepare(next) {
		t.Fatal(run)
	}
	run.Complete(strings.Repeat("长", 12001))
	if run.Prepare(next) || run.State != RunDone || run.Steps[1].Skipped == "" {
		t.Fatal("incomplete result advanced")
	}
}
