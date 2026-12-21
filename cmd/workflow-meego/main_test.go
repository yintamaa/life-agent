package main

import (
	"context"
	"testing"

	"github.com/yintamaa/life-agent/internal/store"
	"github.com/yintamaa/life-agent/pkg/workflow"
)

func TestReadIssue(t *testing.T) {
	calls := 0
	read := func(_ context.Context, item *store.Delivery) (string, error) {
		calls++
		if item.Project != "demo" || item.Item != "42" {
			t.Fatal(item)
		}
		return `{"id":42,"name":"测试标题","description":"private"}`, nil
	}
	request := workflow.Invocation{Action: "issue.read@1", Target: workflow.Target{Provider: "meego.cli@1", Project: "demo", Connection: "local-bytedcli"}, Args: map[string]string{"id": "42"}}
	fields, err := readIssue(t.Context(), request, read)
	if err != nil || len(fields) != 3 || fields["title"] != "测试标题" || len(fields["revision"]) != 64 {
		t.Fatal(fields, err)
	}
	for _, value := range []string{"another/42", "story/detail/42", "42?query", "-1"} {
		request.Args["id"] = value
		if _, err := readIssue(t.Context(), request, read); err == nil {
			t.Fatal("invalid item", value)
		}
	}
	if calls != 1 {
		t.Fatal(calls)
	}
}
