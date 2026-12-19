package roles

import (
	"strings"
	"testing"
)

func TestAssignmentIsolation(t *testing.T) {
	base := Role{ID: "dev", Name: "开发", Agent: "local", Kind: Worker, Notes: "保留原职责"}
	first, err := base.Assign(Request{Specialty: "  前端 "})
	if err != nil || first.Name != "开发 · 前端" || !strings.HasPrefix(first.Notes, base.Notes+"\n") {
		t.Fatal(first, err)
	}
	second, err := base.Assign(Request{Agent: "local"})
	if err != nil || second != base || base.Name != "开发" {
		t.Fatal(second, err)
	}
	if _, err := base.Assign(Request{Specialty: strings.Repeat("测", 24)}); err != nil {
		t.Fatal(err)
	}
	reviewer := Role{ID: "qa", Agent: "local", Kind: Reviewer}
	if _, err := reviewer.Assign(Request{ReviewOf: "task"}); err != nil {
		t.Fatal(err)
	}
	for _, invalid := range []struct {
		role                     Role
		agent, target, specialty string
	}{
		{base, "other", "", ""},
		{base, "", "task", ""},
		{base, "", "", "跨\n行"},
		{base, "", "", strings.Repeat("测", 25)},
		{reviewer, "", "", ""},
		{reviewer, "", "task", "开发"},
		{Role{ID: "other", Agent: "local", Kind: "unknown"}, "", "", ""},
	} {
		if _, err := invalid.role.Assign(Request{Agent: invalid.agent, ReviewOf: invalid.target, Specialty: invalid.specialty}); err == nil {
			t.Fatalf("accepted %+v", invalid)
		}
	}
}

func TestTeamReadinessAndCapacity(t *testing.T) {
	members := []Member{{Reviewer, Scope{"one", "a"}}, {Worker, Scope{"one", "b"}}, {Worker, Scope{"two", "a"}}}
	if Ready(members, 3) {
		t.Fatal("mismatched scope")
	}
	members = append(members, Member{Worker, Scope{"one", "a"}})
	if Ready(members, 1) || !Ready(members, 2) {
		t.Fatal("team needs two slots")
	}
	worker, review := Request{}, Request{ReviewOf: "task"}
	if worker.CheckCapacity(0, 2, true) != nil || worker.CheckCapacity(1, 2, true) == nil ||
		worker.CheckCapacity(1, 2, false) != nil || review.CheckCapacity(1, 2, true) != nil || review.CheckCapacity(2, 2, true) == nil {
		t.Fatal("review reservation or hard limit ignored")
	}
}

func TestReviewIssue(t *testing.T) {
	worker := Member{Worker, Scope{"mac", "repo"}}
	reviewer := Member{Reviewer, worker.Scope}
	if ReviewIssue([]Member{worker, worker}, 2) != "暂无可用的只读复核成员" {
		t.Fatal("two workers cannot review")
	}
	if ReviewIssue([]Member{worker, reviewer}, 2) != "" {
		t.Fatal("matching pair blocked")
	}
	if ReviewIssue([]Member{worker, reviewer}, 1) == "" {
		t.Fatal("insufficient capacity")
	}
}
