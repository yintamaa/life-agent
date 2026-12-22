package api

import (
	"encoding/json"
	"net/http/httptest"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"github.com/yintamaa/life-agent/internal/node"
	"github.com/yintamaa/life-agent/internal/work"
)

func TestWorkbenchRuntimeAccess(t *testing.T) {
	for _, client := range []string{"web", "android", "ios"} {
		t.Run(client, func(t *testing.T) {
			server, db, connector := setup(t)
			server.Auth = NewAuthenticator(AuthConfig{})
			server.Work = work.New(db)
			server.Work.Presets = []work.Preset{{Name: "main", Node: "local", Workspace: "repo", Runtime: "t3"}}
			server.Work.Assistant.Agent = "main"
			dir := t.TempDir()
			t.Setenv("PATH", dir)
			t.Setenv("HOME", dir)
			for _, tool := range []string{"codex", "claude", "agy", "t3", "traecli"} {
				if err := os.WriteFile(filepath.Join(dir, tool), []byte(`#!/bin/sh
case "$*" in
  --version) case "${0##*/}" in
    claude) echo "2.1.322 (Claude Code)";;
    codex) echo "codex-cli 0.179.0";;
    *) echo "${0##*/} v1.0.0";;
  esac;;
  "login status"|"login --status") exit 0;;
  "auth status --json") echo '{"loggedIn":true}';;
  "models") echo 'test-id  Test model';;
  "thread start --help") echo '--json --wait';;
  *) exit 1;;
esac
`), 0700); err != nil {
					t.Fatal(err)
				}
			}
			executor, err := node.New(node.Config{Name: "local", DataDir: t.TempDir(), Workspaces: []node.Workspace{
				{Name: "repo", Path: t.TempDir()}, {Name: "other", Path: t.TempDir()},
			}}, server.Work, "")
			if err != nil {
				t.Fatal(err)
			}
			server.Work.Attach(work.LocalLink{N: executor})
			web, phone := server.Handler(), server.PhoneHandler()
			call := func(path, body string, manage bool, want int, result any) {
				t.Helper()
				method := "GET"
				if body != "" {
					method = "POST"
				}
				request := httptest.NewRequest(method, "http://localhost:7788"+path, strings.NewReader(body))
				request.RemoteAddr = "127.0.0.1:12345"
				request.Header.Set("X-Lifeagent-Admin", "1")
				request.Header.Set("Sec-Fetch-Site", "same-origin")
				if manage {
					request.Header.Set("Origin", "http://localhost:7788")
				}
				response := httptest.NewRecorder()
				if client == "web" {
					web.ServeHTTP(response, request)
				} else {
					if client == "ios" {
						request.Header.Set("User-Agent", "LifeAgentIOS/0.1")
					}
					phone(manage, response, request)
				}
				if response.Code != want {
					t.Fatalf("%s got %d, want %d, %s", path, response.Code, want, response.Body)
				}
				if result != nil {
					if err := json.Unmarshal(response.Body.Bytes(), result); err != nil {
						t.Fatal(err)
					}
				}
			}
			var nodes []work.NodeStatus
			call("/api/nodes", "", true, 200, &nodes)
			if len(nodes) != 1 || !nodes[0].Local || len(nodes[0].Info.Tools) != 5 || len(nodes[0].Info.Runtimes) != 0 {
				t.Fatal(nodes)
			}
			if client != "web" {
				var restricted assistantState
				call("/api/assistant", "", false, 200, &restricted)
				if restricted.ToolTarget == nil || restricted.ToolTarget.Local {
					t.Fatal("phone without grant can manage tools")
				}
			}
			call("/api/nodes/tools", `{"node":"local","action":"refresh"}`, false, 403, nil)
			call("/api/nodes/tools", `{"node":"local","action":"refresh"}`, true, 200, nil)
			call("/api/nodes/tools", `{"node":"local","action":"enable"}`, true, 409, nil)
			call("/api/nodes/tools", `{"node":"local","runtime":"t3","workspace":"repo","action":"enable","path":"elsewhere"}`, true, 400, nil)
			for _, tool := range nodes[0].Info.Tools {
				server.Work.Presets = append(server.Work.Presets, work.Preset{
					Name: tool.Name, Runtime: tool.Name, Node: "local", Workspace: "repo", VerifiedOnly: true,
				})
				body := `{"node":"local","workspace":"repo","runtime":"` + tool.Name + `","action":"enable","key":"` + tool.Keys["repo"] + `"}`
				call("/api/nodes/tools", body, false, 403, nil)
				call("/api/nodes/tools", strings.Replace(body, `"repo"`, `"other"`, 1), true, 409, nil)
				call("/api/nodes/tools", body, true, 200, nil)
				var main assistantState
				call("/api/assistant", "", true, 200, &main)
				if main.Main != nil || main.ToolTarget == nil || !main.ToolTarget.Local || !slices.Contains(main.Runtimes, tool.Name) {
					t.Fatal("main tool unavailable or started without sending", main)
				}
				var candidates []work.AgentStatus
				call("/api/agents", "", true, 200, &candidates)
				canReview := tool.Name == "codex" || tool.Name == "claude-code"
				if len(candidates) != 2 || !slices.ContainsFunc(candidates, func(a work.AgentStatus) bool {
					return a.Name == tool.Name && a.Available && a.CanReview == canReview
				}) {
					t.Fatal("unexpected verified presets or read-only support", candidates)
				}
				review := `{"kind":"resident","name":"review-` + tool.Name + `","agent":"` + tool.Name + `","assistant_role":"reviewer","notes":"check"}`
				if canReview {
					call("/api/templates", review, true, 200, nil)
				} else {
					call("/api/templates", review, true, 400, nil)
				}
				if _, err := server.Work.SessionModels(t.Context(), "local", "other", tool.Name); err == nil {
					t.Fatal("catalog outside project")
				}
				call("/api/nodes/tools", strings.Replace(body, `"enable"`, `"disable"`, 1), true, 200, nil)
				call("/api/templates", strings.Replace(review, "review-", "unavailable-", 1), true, 400, nil)
				if _, names := server.Work.RuntimeOptions(t.Context()); len(names) != 0 {
					t.Fatal("revoked tool still available", names)
				}
			}
			if connector.sends.Load() != 0 {
				t.Fatal("tool management sent a message")
			}
		})
	}
}
