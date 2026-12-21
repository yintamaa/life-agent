package agent

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

func TestClaudeNativeApproval(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "claude")
	const script = `#!/bin/sh
case "$*" in *--permission-mode*|*--permission-prompts*|*--settings*) exit 1;; esac
case "$*" in *"--permission-prompt-tool stdio"*) ;; *) exit 2;; esac
read -r first
echo '{"type":"control_request","request_id":"yes","request":{"subtype":"can_use_tool","tool_name":"Bash","input":{"command":"pwd"},"decision_reason":"confirm"}}'
read -r reply
case "$reply" in *'"request_id":"yes"'*'"behavior":"allow"'*'"updatedInput":{"command":"pwd"}'*'"subtype":"success"'*'"type":"control_response"'*) ;; *) exit 3;; esac
echo '{"type":"control_request","request_id":"no","request":{"subtype":"can_use_tool","tool_name":"Read","input":{"file_path":"sample"}}}'
read -r reply
case "$reply" in *'"request_id":"no"'*'"behavior":"deny"'*) ;; *) exit 4;; esac
echo '{"type":"control_request","request_id":"opaque","request":{"subtype":"can_use_tool","tool_name":"Bash","input":{}}}'
read -r reply
case "$reply" in *'"request_id":"opaque"'*'"behavior":"deny"'*) ;; *) exit 5;; esac
echo '{"type":"control_request","request_id":"unknown","request":{"subtype":"other","tool_name":"Read","input":{"file_path":"sample"}}}'
read -r reply
case "$reply" in *'"request_id":"unknown"'*'"behavior":"deny"'*) ;; *) exit 6;; esac
echo '{"type":"control_request","request_id":"cancelled","request":{"subtype":"can_use_tool","tool_name":"Write","input":{"file_path":"sample"}}}'
echo '{"type":"control_cancel_request","request_id":"cancelled"}'
echo '{"type":"control_request","request_id":"last","request":{"subtype":"can_use_tool","tool_name":"Read","input":{"file_path":"sample"}}}'
read -r reply
case "$reply" in *'"request_id":"last"'*'"behavior":"deny"'*) ;; *) exit 7;; esac
echo '{"type":"result","result":"ok"}'
`
	if err := os.WriteFile(path, []byte(script), 0700); err != nil {
		t.Fatal(err)
	}
	var calls atomic.Int32
	ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
	defer cancel()
	spec := Spec{Workdir: dir, SessionID: "prior", Prompt: "continue", Approve: func(ctx context.Context, tool, input, reason string) bool {
		if tool == "Write" {
			<-ctx.Done()
			return true
		}
		calls.Add(1)
		return tool == "Bash" && input == `{"command":"pwd"}` && reason == "confirm"
	}}
	if err := (&ClaudeCode{Path: path}).Run(ctx, spec, func(Event) {}); err != nil || calls.Load() != 3 {
		t.Fatalf("approval count %d, err %v", calls.Load(), err)
	}
}

func TestClaudeRestrictedTurns(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "claude")
	runtime := &ClaudeCode{Path: path, PermissionMode: "default"}
	spec := Spec{Workdir: dir, Prompt: "--help", ReadOnly: true}
	const script = `#!/bin/sh
case "$*" in *"--permission-mode default"*"--permission-prompts none"*"--settings "*"-- --help") ;; *) exit 1;; esac
echo '{"type":"result","result":"ok"}'
`
	if err := os.WriteFile(path, []byte(script), 0700); err != nil {
		t.Fatal(err)
	}
	if err := runtime.Run(t.Context(), spec, func(Event) { t.Fatal("started without hook") }); err == nil {
		t.Fatal("read-only task accepted without hook")
	}
	spec.HookCommand = "fixture hook"
	if err := runtime.Run(t.Context(), spec, func(Event) {}); err != nil {
		t.Fatal(err)
	}
}

func TestBrowserActionTitle(t *testing.T) {
	event, _, _ := parseCodex([]byte(`{"type":"item.started","item":{"type":"mcp_tool_call","server":"cua_repl","tool":"js","arguments":{"code":"readSource()","title":"查看工作区选择逻辑"}}}`))
	if event == nil || event.Input != "查看工作区选择逻辑" {
		t.Fatalf("unexpected browser action: %+v", event)
	}
}

func TestCodexResumeApprovalScope(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "codex")
	const script = `#!/bin/sh
read -r init
echo '{"id":1,"result":{}}'
read -r ready
read -r thread
case "$thread" in *'"sandbox"'*|*'"approvalPolicy"'*) exit 1;; esac
case "$thread" in *'"thread/resume"'*'"threadId":"abc"'*) ;; *) exit 2;; esac
echo '{"id":2,"result":{"thread":{"id":"abc"}}}'
read -r start
echo '{"id":3,"result":{"turn":{"id":"current"}}}'
echo '{"id":4,"method":"item/commandExecution/requestApproval","params":{"threadId":"abc","turnId":"prior","command":"pwd"}}'
read -r reply
case "$reply" in *decline*) ;; *) exit 3;; esac
echo '{"id":5,"method":"item/fileChange/requestApproval","params":{"threadId":"other","turnId":"current","grantRoot":"/work"}}'
read -r reply
case "$reply" in *decline*) ;; *) exit 4;; esac
echo '{"id":6,"method":"item/fileChange/requestApproval","params":{"threadId":"abc","turnId":"current","grantRoot":"/work"}}'
read -r reply
case "$reply" in *'"id":6'*'"decision":"accept"'*) ;; *) exit 5;; esac
echo '{"method":"item/completed","params":{"threadId":"abc","item":{"type":"agentMessage","text":"done"}}}'
echo '{"method":"turn/completed","params":{"threadId":"abc","turn":{"id":"current","status":"completed"}}}'
`
	if err := os.WriteFile(path, []byte(script), 0700); err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
	defer cancel()
	var calls atomic.Int32
	spec := Spec{Workdir: dir, SessionID: "abc", Prompt: "continue", PublishInput: func(LiveInput) {},
		Approve: func(_ context.Context, tool, input, reason string) bool {
			calls.Add(1)
			return tool == "Edit" && input == "/work"
		}}
	if err := (&Codex{Path: path}).Run(ctx, spec, func(Event) {}); err != nil || calls.Load() != 1 {
		t.Fatalf("approval count %d, err %v", calls.Load(), err)
	}
}

// A local CLI fixture enforces the app-server sequence. The approval and
// steer response use overlapping RPC IDs, on opposite sides of the wire.
func TestNativeAssistantInput(t *testing.T) {
	for _, tc := range []struct{ name, script string }{
		{"codex", `
read -r init
echo '{"id":1,"result":{}}'
read -r ready
read -r thread
case "$thread" in *'"sandbox"'*|*'"approvalPolicy"'*) exit 2;; esac
echo '{"id":2,"result":{"thread":{"id":"abc"}}}'
read -r start
echo '{"id":3,"result":{"turn":{"id":"round"}}}'
read -r steer
case "$steer" in *'expectedTurnId":"round"'*'new direction'*) ;; *) exit 3;; esac
echo '{"id":4,"method":"item/commandExecution/requestApproval","params":{"threadId":"abc","turnId":"round","command":"fixture"}}'
echo '{"id":4,"result":{"turnId":"round"}}'
read -r decision
case "$decision" in *decline*) ;; *) exit 4;; esac
echo '{"id":5,"method":"item/commandExecution/requestApproval","params":{"threadId":"abc","turnId":"round","itemId":"opaque operation"}}'
read -r decision
case "$decision" in *decline*) ;; *) exit 5;; esac
echo '{"method":"item/completed","params":{"threadId":"abc","item":{"type":"agentMessage","text":"done"}}}'
echo '{"method":"turn/completed","params":{"threadId":"abc","turn":{"id":"round","status":"completed"}}}'
`},
		{"claude", `
read -r first
case "$first" in *'first request'*) ;; *) exit 2;; esac
echo '{"type":"system","subtype":"init","session_id":"session"}'
read -r steer
case "$steer" in *'new direction'*) ;; *) exit 3;; esac
echo '{"type":"result","result":"done","is_error":false}'
`},
	} {
		t.Run(tc.name, func(t *testing.T) {
			dir := t.TempDir()
			path := filepath.Join(dir, tc.name)
			if err := os.WriteFile(path, []byte("#!/bin/sh\n"+tc.script), 0700); err != nil {
				t.Fatal(err)
			}
			ctx, cancel := context.WithTimeout(t.Context(), 8*time.Second)
			defer cancel()
			input := make(chan LiveInput, 1)
			s := Spec{Workdir: dir, Prompt: "first request", PublishInput: func(fn LiveInput) {
				if fn != nil {
					input <- fn
				}
			}, Approve: func(_ context.Context, tool, raw, _ string) bool {
				if tool != "Bash" || raw != "fixture" {
					t.Error("wrong approval")
				}
				return false
			}}
			var rt Runtime = &Codex{Path: path}
			if tc.name == "claude" {
				rt = &ClaudeCode{Path: path}
			}
			var result string
			done := make(chan error, 1)
			go func() {
				done <- rt.Run(ctx, s, func(ev Event) {
					if ev.Type == EvResult {
						result = ev.Text
					}
				})
			}()
			select {
			case fn := <-input:
				if err := fn(ctx, "new direction"); err != nil {
					t.Fatal(err)
				}
			case err := <-done:
				t.Fatal("CLI exited before input", err)
			case <-ctx.Done():
				t.Fatal(ctx.Err())
			}
			if err := <-done; err != nil || !strings.Contains(result, "done") {
				t.Fatalf("unexpected result %q, %v", result, err)
			}
		})
	}
}
