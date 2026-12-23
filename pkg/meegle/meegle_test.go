package meegle

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func cli(t *testing.T, script string) string {
	t.Helper()
	path := filepath.Join(t.TempDir(), "meegle")
	if err := os.WriteFile(path, []byte("#!/bin/sh\nset -eu\n"+script), 0700); err != nil {
		t.Fatal(err)
	}
	return path
}

func TestResolve(t *testing.T) {
	ctx := t.Context()
	exe := cli(t, `
test "$*" = 'url decode --url https://project.feishu.cn/meego/demo/story/detail/42 --format json'
echo '{"url_kind":"workitem_detail","simple_name":"demo","work_item_id":"42"}'
`)
	for _, v := range []string{"p_1/42", "demo/42", "https://project.feishu.cn/meego/demo/story/detail/42?private=hidden#test"} {
		if id, err := Resolve(ctx, exe, "p_1", "demo", v); err != nil || id != "42" {
			t.Errorf("%q: %s %v", v, id, err)
		}
	}
	for _, bad := range []string{"p_2/42", "demo/0", "demo/1/2", "--help", "demo/42;bad", "http://project.feishu.cn/demo/story/detail/42", "https://a@project.feishu.cn/demo/story/detail/42", "https://example.org/demo/story/detail/42"} {
		if _, err := Resolve(ctx, exe, "p_1", "demo", bad); err == nil {
			t.Error(bad)
		}
	}
	other := cli(t, `echo '{"url_kind":"workitem_create","simple_name":"demo","work_item_id":"42"}'`)
	if _, err := Resolve(ctx, other, "p_1", "demo", "https://project.feishu.cn/demo/story/create"); err == nil {
		t.Fatal("creation link accepted")
	}
	if _, err := Resolve(ctx, exe, "p_1", "other", "https://project.feishu.cn/meego/demo/story/detail/42"); err == nil {
		t.Fatal("wrong alias")
	}
}
func TestRead(t *testing.T) {
	t.Setenv("UNRELATED_HUB_VALUE", "private")
	exe := cli(t, `
test -z "${UNRELATED_HUB_VALUE:-}"
test "$MEEGLE_TELEMETRY" = disabled
test "$MEEGLE_AI_HANDOFF" = disabled
if [ "$*" = 'auth status --format json' ]; then
 echo '{"authenticated":true}'
 exit
fi
test "$*" = 'workitem get --project-key demo --work-item-id 42 --format json --envelope --fields ["description"] --auto-paginate'
echo '{"data":{"work_item_attribute":{"work_item_id":42,"project_key":"demo","work_item_name":"Summary"},"work_item_fields":[{"field_value":"body"}]},"meta":{"logid":"private"},"error":null}'
`)
	item, err := Read(t.Context(), exe, "demo", "42", true)
	if err != nil || item.ID != "42" || item.Title != "Summary" || strings.Contains(string(item.Data), "private") || !strings.Contains(string(item.Data), "body") {
		t.Fatal(item, err)
	}
	fields := item.Fields()
	if len(fields) != 3 || fields["id"] != "42" || fields["title"] != "Summary" || len(fields["revision"]) != 64 {
		t.Fatal(fields)
	}
	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	if _, err := Read(ctx, exe, "demo", "42", true); err != context.Canceled {
		t.Fatal(err)
	}
}
func TestReadFailure(t *testing.T) {
	for _, test := range []struct{ cmd, want string }{
		{`echo '{"authenticated":false,"reason":"no local token"}'; exit 1`, "auth login"},
		{`echo '{"authenticated":false,"reason":"token rejected by server"}'; exit 1`, "auth login"},
		{`echo '{"authenticated":false,"reason":"server unreachable: private"}'; exit 2`, "网络"},
		{`echo private >&2; exit 1`, "auth status"},
		{`if [ "$1" = auth ];then echo '{"authenticated":true}';exit;fi
    echo private;exit 1`, "阅读权限"},
	} {
		if _, err := Read(t.Context(), cli(t, test.cmd), "demo", "42", false); err == nil || !strings.Contains(err.Error(), test.want) || strings.Contains(err.Error(), "private") {
			t.Errorf("%s %v", test.want, err)
		}
	}
	if _, err := Read(t.Context(), filepath.Join(t.TempDir(), "absent"), "demo", "42", false); err == nil || !strings.Contains(err.Error(), "安装") {
		t.Error(err)
	}
}

func TestParse(t *testing.T) {
	for _, v := range []string{
		`{"data":{"work_item_id":"42","name":"Demo"}}`,
		`{"data":{"id":42,"title":"Demo"}}`,
		`{"data":{"work_item_attribute":{"id":"42","work_item_name":"Demo"}}}`,
	} {
		if item, e := parse([]byte(v), "demo", "42"); e != nil || item.Title != "Demo" {
			t.Error(v, e)
		}
	}
	for _, v := range []string{
		`{"data":{"id":"42","title":"Demo"},"error":{"message":"hidden"}}`,
		`{"data":{"id":42,"name":"Demo"},"meta":{"truncated":true}}`,
		`{"data":{"id":"42","name":"Demo","pagination":{"has_more":true}}}`,
		`{"data":{"work_item_attribute":{"id":"43","work_item_name":"Demo"}}}`,
		`{"data":{"id":42,"name":"Demo","work_item_attribute":{"work_item_id":"43"}}}`,
		`{"data":{"id":42,"work_item_id":"45","name":"Demo"}}`,
		`{"data":{"project_key":"other","id":42,"name":"Demo"}}`,
		`{"data":{"work_item_attribute":{"id":42,"project_key":"other","name":"Demo"}}}`,
		`{"data":[{"id":42,"name":"Demo"}]}`, `{"data":{"name":"Demo"}}`, `{"data":{"id":42,"name":" "}}`, `{}`,
	} {
		if _, e := parse([]byte(v), "demo", "42"); e == nil {
			t.Error(v)
		}
	}
}

// Use a clean home for an optional check against the actual public binary.
// A temporary HOME cannot isolate every OS keychain. Only check the CLI
// status here. Even on a signed-in computer never query a real work item.
func TestOfficialCLI(t *testing.T) {
	exe := os.Getenv("TEST_MEEGLE_BIN")
	if exe == "" {
		t.Skip("TEST_MEEGLE_BIN is not set")
	}
	t.Setenv("HOME", t.TempDir())
	for _, url := range []string{"https://project.feishu.cn/demo/story/detail/42", "https://meegle.com/meego/demo/issue/detail/42"} {
		if id, e := Resolve(t.Context(), exe, "proj", "demo", url); e != nil || id != "42" {
			t.Fatal(id, e)
		}
	}
	raw, err := run(t.Context(), exe, "auth", "status", "--format", "json")
	var status struct {
		Authenticated *bool
		Reason        string
	}
	if json.Unmarshal(raw, &status) != nil || status.Authenticated == nil {
		t.Fatal("missing CLI login status")
	}
	if *status.Authenticated {
		t.Skip("CLI is already authorized, no work item was requested")
	}
	if err == nil || status.Reason != "no local token" {
		t.Fatal("unexpected signed-out CLI status")
	}
}
