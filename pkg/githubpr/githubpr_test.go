package githubpr

import (
	"context"
	"strings"
	"testing"
)

const headSHA = "1111111111111111111111111111111111111111"
const mergedSHA = "2222222222222222222222222222222222222222"

const good = `{"data":{"repository":{"nameWithOwner":"org/demo","pullRequest":{
 "number":7,"body":"Meegle: demo/42","state":"OPEN","headRefName":"task","baseRefName":"main",
 "headRefOid":"` + headSHA + `","headRepository":{"nameWithOwner":"org/demo"},"isDraft":false,"autoMergeRequest":null,
 "mergeable":"MERGEABLE","mergeStateStatus":"CLEAN","reviewDecision":"APPROVED",
 "commits":{"nodes":[{"commit":{"oid":"` + headSHA + `","statusCheckRollup":{"state":"SUCCESS","contexts":{
 "totalCount":2,"pageInfo":{"hasNextPage":false},"nodes":[{"__typename":"CheckRun","status":"COMPLETED","conclusion":"SUCCESS"},{"__typename":"StatusContext","state":"SUCCESS"}]}}}}]}
}}}}`

func sample() Request {
	return Request{Repo: "org/demo", Base: "main", Head: "task", SHA: headSHA, Project: "demo", Item: "42", Number: 7}
}

func TestCheck(t *testing.T) {
	for _, test := range [][2]string{
		{"", ""}, {"org/demo", "org/wrong"}, {`"headRepository":{"nameWithOwner":"org/demo"}`, `"headRepository":{"nameWithOwner":"fork/demo"}`},
		{"demo/42", "demo/420"}, {"demo/42", `demo/42\nMeegle: demo/21`}, {"Meegle:", "Ticket:"}, {"OPEN", "CLOSED"}, {"task", "stale"}, {"main", "old"},
		{headSHA, mergedSHA}, {`"oid":"` + headSHA, `"oid":"` + mergedSHA}, {"APPROVED", "CHANGES_REQUESTED"}, {"APPROVED", ""}, {"CLEAN", "BLOCKED"}, {"MERGEABLE", "CONFLICTING"},
		{`"isDraft":false`, `"isDraft":true`}, {`"autoMergeRequest":null`, `"autoMergeRequest":{}`}, {`"autoMergeRequest":null,`, ""},
		{"COMPLETED", "IN_PROGRESS"}, {`"conclusion":"SUCCESS"`, `"conclusion":"FAILURE"`}, {"StatusContext", "unknown"},
		{"SUCCESS", "PENDING"}, {`"hasNextPage":false`, `"hasNextPage":true`}, {`"totalCount":2`, `"totalCount":3`},
		{`"data":`, `"errors":[{}],"data":`},
	} {
		raw := strings.Replace(good, test[0], test[1], 1)
		api := func(ctx context.Context, args ...string) (string, error) {
			if args[0] != "graphql" || args[len(args)-1] != "number=7" {
				t.Fatal(args)
			}
			return raw, nil
		}
		ok, _, err := sample().Check(t.Context(), api)
		if ok != (test[0] == "") || ok && err != nil {
			t.Errorf("change %v: %v %v", test, ok, err)
		}
	}
}
func TestCreateMergeReceipt(t *testing.T) {
	ctx := t.Context()
	r := sample()
	r.Number = 0
	n, err := r.Create(ctx, func(ctx context.Context, args ...string) (string, error) {
		if strings.Join(args, " ") != "repos/org/demo/pulls --method POST -f head=task -f base=main -f title=feat: demo/42 -f body=Meegle: demo/42" {
			t.Fatal(args)
		}
		return `{"number":7,"html_url":"https://github.com/org/demo/pull/7"}`, nil
	})
	if err != nil || n != 7 {
		t.Fatal(n, err)
	}
	r.Number = n
	err = r.Merge(ctx, func(ctx context.Context, args ...string) (string, error) {
		if strings.Join(args, " ") != "repos/org/demo/pulls/7/merge --method PUT -f sha="+headSHA+" -f merge_method=merge" {
			t.Fatal(args)
		}
		return `{"merged":true,"sha":"` + mergedSHA + `"}`, nil
	})
	if err != nil {
		t.Fatal(err)
	}
	for _, state := range []string{"OPEN", "MERGED"} {
		commit, e := r.MergedCommit(ctx, func(ctx context.Context, args ...string) (string, error) {
			return strings.Replace(good, `"state":"OPEN"`, `"state":"`+state+`","mergeCommit":{"oid":"`+mergedSHA+`"}`, 1), nil
		})
		if (state == "MERGED") != (e == nil && commit == mergedSHA) {
			t.Fatal(state, commit, e)
		}
	}
	for _, bad := range []string{"demo", "org/..", "-R/demo", "foo/org/demo", "org/test?q=1", "org/demo#1"} {
		r.Repo = bad
		if r.Merge(ctx, nil) == nil {
			t.Fatal(bad)
		}
	}
}
