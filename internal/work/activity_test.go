package work

import (
	"context"
	"path/filepath"
	"testing"
	"time"

	"github.com/yintamaa/life-agent/internal/node"
	"github.com/yintamaa/life-agent/internal/store"
	"github.com/yintamaa/life-agent/internal/triage"
	"github.com/yintamaa/life-agent/pkg/agent"
)

func TestActivity(t *testing.T) {
	cases := []struct{ tool, in, want string }{
		{"Edit", "/repo/internal/work/work.go", "改 work.go"},
		{"Read", "README.md", "读 README.md"},
		{"Write", "docs/a.md", "写 a.md"},
		{"Bash", "go test ./internal/... -count=1", "跑测试"},
		{"PowerShell", "go test ./...", "跑测试"},
		{"Bash", "git commit -m 'fix go test'", "提交代码"},
		{"Bash", "cat tsconfig.json", "读 tsconfig.json"},
		{"Bash", "go test ./... && rm -rf /tmp/x", "跑 go test ./... && rm -rf /tmp/x"},
		{"Bash", "npx tsc -b", "构建"},
		{"Bash", "cd /repo && git commit -m x", "提交代码"},
		{"shell", "bash -lc 'git status --short'", "看改动"},
		{"exec", "await Promise.allSettled([[\"files\", \"ls\"]])", "跑命令"},
		{"Bash", "ls -la", "跑 ls -la"},
		{"shell", "bash -lc 'sed -n 1,120p android/app/HubSocket.kt'", "读 HubSocket.kt"},
		{"Bash", "cat README.md", "读 README.md"},
		{"edit", `[{"path":"/r/web/src/App.tsx","kind":"update"}]`, "改 App.tsx"},
		{"Grep", "TODO", "搜索 TODO"},
		{"TodoWrite", `{"todos":[]}`, "更新计划"},
		{"WebFetch", "https://example.com/a/b", "看网页 example.com"},
		{"mcp.search", "{}", "调用 mcp.search"},
		{"", "", ""},
	}
	for _, c := range cases {
		if got := Activity(c.tool, c.in); got != c.want {
			t.Errorf("Activity(%q, %q) = %q, want %q", c.tool, c.in, got, c.want)
		}
	}
	long := Activity("Bash", "echo 一二三四五六七八九十一二三四五六七八九十一二三四五六七八九十一二三四五六七八九十")
	if n := len([]rune(long)); n != activityMax {
		t.Errorf("long activity has %d runes: %q", n, long)
	}
}

// The activity line follows the agent's latest step and clears between turns.
func TestActivityFollowsEvents(t *testing.T) {
	ctx := context.Background()
	tri, _ := triage.New(triage.Config{})
	st, err := store.Open(filepath.Join(t.TempDir(), "t.db"), tri)
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	m := New(st)
	_ = st.CreateTask(ctx, store.Task{ID: "t-0001", Title: "x", Status: store.TaskQueued, Node: "n", Workspace: "w", Runtime: "claude-code"})
	get := func() store.Task { tk, _ := st.GetTask(ctx, "t-0001"); return tk }

	start := time.Now().Add(-time.Minute).Truncate(time.Millisecond)
	_ = m.SessionEvent(ctx, "t-0001", agent.Event{Type: node.EvState, Text: node.StateRunning, At: start})
	if tk := get(); tk.TurnAt == nil || !tk.TurnAt.Equal(start) || tk.Activity != "" {
		t.Fatalf("turn start: %+v %q", tk.TurnAt, tk.Activity)
	}
	_ = m.SessionEvent(ctx, "t-0001", agent.Event{Type: agent.EvTool, Tool: "Edit", Input: "/r/internal/work/work.go", At: time.Now()})
	if tk := get(); tk.Activity != "改 work.go" || tk.ActivityAt == nil {
		t.Fatalf("after tool: %q", tk.Activity)
	}
	_ = m.ApprovalRequest(ctx, node.ApprovalReq{ID: "a1", TaskID: "t-0001", Tool: "Bash", Input: "git push origin x", ExpiresAt: time.Now().Add(time.Hour)})
	if tk := get(); tk.Activity != "等你批准：跑 git push origin x" {
		t.Fatalf("waiting: %q", tk.Activity)
	}
	_ = m.SessionEvent(ctx, "t-0001", agent.Event{Type: agent.EvText, Text: "好了", At: time.Now()})
	if tk := get(); tk.Activity != "" {
		t.Fatalf("text clears: %q", tk.Activity)
	}
	_ = m.SessionEvent(ctx, "t-0001", agent.Event{Type: agent.EvTool, Tool: "Bash", Input: "go test ./...", At: time.Now()})
	_ = m.SessionEvent(ctx, "t-0001", agent.Event{Type: node.EvState, Text: node.StateIdle, At: time.Now()})
	if tk := get(); tk.Activity != "" || tk.TurnAt == nil || !tk.TurnAt.Equal(start) {
		t.Fatalf("turn end: %q %v", tk.Activity, tk.TurnAt)
	}
}
