package agent

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// A local CLI fixture enforces the app-server sequence. The approval and
// steer response use overlapping RPC IDs, on opposite sides of the wire.
func TestNativeAssistantInput(t *testing.T) {
	for _, tc := range []struct{ name, script string }{
		{"codex", `
read -r init
echo '{"id":1,"result":{}}'
read -r ready
read -r thread
case "$thread" in *workspace-write*) ;; *) exit 2;; esac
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
