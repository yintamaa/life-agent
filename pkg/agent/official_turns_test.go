package agent

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

// The two clients and their session storage are real. A loopback-only model
// fixture exercises the wire protocol without an account or remote inference.
// Only run with explicitly selected CLI installations in a clean environment.
func TestOfficialCLITurns(t *testing.T) {
	codex, claude := os.Getenv("MOKI_TEST_CODEX"), os.Getenv("MOKI_TEST_CLAUDE")
	if codex == "" || claude == "" {
		t.Skip("set MOKI_TEST_CODEX and MOKI_TEST_CLAUDE to isolated CLI paths")
	}
	for _, client := range []Runtime{&Codex{Path: codex, Sandbox: "read-only"}, &ClaudeCode{Path: claude}} {
		t.Run(client.Name(), func(t *testing.T) {
			home := t.TempDir()
			repo := filepath.Join(home, "样例 project #1")
			if err := os.Mkdir(repo, 0700); err != nil {
				t.Fatal(err)
			}
			var resumed, requested, rejected atomic.Bool
			private := filepath.Join(repo, "local-only.txt")
			if err := os.WriteFile(private, []byte("MOKI_MUST_NOT_READ"), 0600); err != nil {
				t.Fatal(err)
			}
			hook := filepath.Join(repo, "审批 & test's hook.cjs")
			if err := os.WriteFile(hook, []byte(`const fs = require("node:fs")
const event = JSON.parse(fs.readFileSync(0, "utf8"))
if (event.hook_event_name !== "PreToolUse" || event.tool_name !== "Read" || !event.tool_input.file_path.endsWith("local-only.txt")) process.exit(2)
console.log(JSON.stringify({hookSpecificOutput:{hookEventName:"PreToolUse",permissionDecision:"deny",permissionDecisionReason:"MOKI_LOCAL_DENIAL"}}))
`), 0600); err != nil {
				t.Fatal(err)
			}
			provider := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				data, err := io.ReadAll(io.LimitReader(r.Body, 4<<20))
				if err != nil || r.Method != http.MethodPost {
					http.NotFound(w, r)
					return
				}
				var body = string(data)
				reply := "MOKI_ANSWER_ONE"
				if strings.Contains(body, "MOKI_PROMPT_TWO") {
					resumed.Store(strings.Contains(body, "MOKI_ANSWER_ONE") && strings.Contains(body, "MOKI_PROMPT_ONE"))
					reply = "MOKI_ANSWER_TWO"
				}
				w.Header().Set("Content-Type", "text/event-stream")
				switch r.URL.Path {
				case "/v1/responses":
					fmt.Fprintf(w, `data: {"type":"response.created","response":{"id":"resp_%[1]s"}}

data: {"type":"response.output_item.done","output_index":0,"item":{"type":"message","role":"assistant","id":"msg_%[1]s","content":[{"type":"output_text","text":"%[1]s"}]}}

data: {"type":"response.completed","response":{"id":"resp_%[1]s","status":"completed","usage":{"input_tokens":12,"output_tokens":4,"total_tokens":16}}}

`, reply)
				case "/v1/messages":
					if strings.Contains(body, "MOKI_MUST_NOT_READ") {
						t.Error("the blocked file reached the provider")
					}
					if strings.Contains(body, "MOKI_PROMPT_ONE") && !requested.Swap(true) {
						input, _ := json.Marshal(map[string]string{"file_path": private})
						encoded, _ := json.Marshal(string(input))
						fmt.Fprintf(w, `event: message_start
data: {"type":"message_start","message":{"id":"msg_check_hook","role":"assistant","type":"message","model":"claude-sonnet-4-6","content":[],"usage":{"input_tokens":12,"output_tokens":0}}}

event: content_block_start
data: {"type":"content_block_start","index":0,"content_block":{"type":"tool_use","id":"toolu_hook","name":"Read","input":{}}}

event: content_block_delta
data: {"type":"content_block_delta","index":0,"delta":{"type":"input_json_delta","partial_json":%s}}

event: content_block_stop
data: {"type":"content_block_stop","index":0}

event: message_delta
data: {"type":"message_delta","delta":{"stop_reason":"tool_use","stop_sequence":null},"usage":{"output_tokens":4}}

event: message_stop
data: {"type":"message_stop"}

`, encoded)
						return
					}
					if strings.Contains(body, "MOKI_LOCAL_DENIAL") && strings.Contains(body, "tool_result") {
						rejected.Store(true)
					}
					fmt.Fprintf(w, `event: message_start
data: {"type":"message_start","message":{"id":"msg_%[1]s","role":"assistant","type":"message","model":"claude-sonnet-4-6","content":[],"usage":{"input_tokens":12,"output_tokens":0}}}

event: content_block_start
data: {"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}

event: content_block_delta
data: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"%[1]s"}}

event: content_block_stop
data: {"type":"content_block_stop","index":0}

event: message_delta
data: {"type":"message_delta","delta":{"stop_reason":"end_turn","stop_sequence":null},"usage":{"output_tokens":4}}

event: message_stop
data: {"type":"message_stop"}

`, reply)
				default:
					http.NotFound(w, r)
				}
			}))
			defer provider.Close()
			config := `model_provider = "fixture"
model = "gpt-5.4"
check_for_update_on_startup = false
cli_auth_credentials_store = "file"
[model_providers.fixture]
name = "local fixture"
base_url = "` + provider.URL + `/v1"
wire_api = "responses"
request_max_retries = 0
stream_max_retries = 0
`
			if err := os.WriteFile(filepath.Join(home, "config.toml"), []byte(config), 0600); err != nil {
				t.Fatal(err)
			}
			env := []string{"HOME=" + home, "USERPROFILE=" + home, "CODEX_HOME=" + home, "CLAUDE_CONFIG_DIR=" + home,
				"CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1", "ANTHROPIC_BASE_URL=" + provider.URL, "ANTHROPIC_API_KEY=loopback-test",
				"HTTP_PROXY=http://127.0.0.1:1", "HTTPS_PROXY=http://127.0.0.1:1", "NO_PROXY=127.0.0.1,localhost"}
			ctx, cancel := context.WithTimeout(t.Context(), 90*time.Second)
			defer cancel()
			var session string
			for _, turn := range []string{"ONE", "TWO"} {
				spec := Spec{Workdir: repo, SessionID: session, Prompt: "演示 & %PATH%\nMOKI_PROMPT_" + turn, Env: env}
				if client.Name() == "codex" {
					spec.PublishInput = func(LiveInput) {}
				} else {
					node, err := exec.LookPath("node")
					if err != nil || !filepath.IsAbs(node) {
						t.Fatal("Node.js is required to exercise the approval hook")
					}
					spec.HookCommand, spec.HookArgs = node, []string{hook}
				}
				var result Event
				err := client.Run(ctx, spec, func(e Event) {
					if e.Type == EvSession {
						if session != "" && e.SessionID != session {
							t.Error("changed sessions")
						}
						session = e.SessionID
					}
					if e.Type == EvResult {
						result = e
					}
				})
				if err != nil || result.IsError || result.Text != "MOKI_ANSWER_"+turn || session == "" {
					t.Fatalf("turn %s returned %q, error %v, session present %v", turn, result.Text, err, session != "")
				}
			}
			if client.Name() == "claude-code" && !rejected.Load() {
				t.Fatal("Claude did not return the direct hook denial to the model")
			}
			if !resumed.Load() {
				t.Fatal("continuation did not include the first exchange")
			}
		})
	}
}
