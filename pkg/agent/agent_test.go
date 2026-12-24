package agent

import (
	"encoding/json"
	"slices"
	"testing"
)

func TestParseClaude(t *testing.T) {
	evs := parseClaude([]byte(`{"type":"system","subtype":"init","session_id":"s1"}`))
	if len(evs) != 1 || evs[0].SessionID != "s1" {
		t.Fatalf("init: %+v", evs)
	}
	evs = parseClaude([]byte(`{"type":"assistant","message":{"content":[{"type":"text","text":"hi"},{"type":"tool_use","name":"Bash","input":{"command":"git status"}}]}}`))
	if len(evs) != 2 || evs[0].Text != "hi" || evs[1].Tool != "Bash" || evs[1].Input != "git status" {
		t.Fatalf("assistant: %+v", evs)
	}
	evs = parseClaude([]byte(`{"type":"user","message":{"content":[{"type":"tool_result","content":[{"type":"text","text":"clean"}],"is_error":false}]}}`))
	if len(evs) != 1 || evs[0].Type != EvToolResult || evs[0].Text != "clean" {
		t.Fatalf("tool_result: %+v", evs)
	}
	evs = parseClaude([]byte(`{"type":"result","subtype":"success","result":"OK","is_error":false,"total_cost_usd":0.09,"session_id":"s1"}`))
	if len(evs) != 1 || evs[0].Type != EvResult || evs[0].Text != "OK" || evs[0].CostUSD != 0.09 {
		t.Fatalf("result: %+v", evs)
	}
}

func TestParseCodex(t *testing.T) {
	ev, _, _ := parseCodex([]byte(`{"type":"thread.started","thread_id":"th1"}`))
	if ev == nil || ev.SessionID != "th1" {
		t.Fatalf("thread: %+v", ev)
	}
	ev, final, _ := parseCodex([]byte(`{"type":"item.completed","item":{"id":"i1","type":"agent_message","text":"OK"}}`))
	if ev == nil || ev.Text != "OK" || final != "OK" {
		t.Fatalf("message: %+v", ev)
	}
	ev, _, _ = parseCodex([]byte(`{"type":"item.completed","item":{"id":"i0","type":"error","message":"deprecated flag"}}`))
	if ev == nil || ev.Type != EvLog {
		t.Fatalf("error item should be a log, got %+v", ev)
	}
	ev, _, _ = parseCodex([]byte(`{"type":"item.completed","item":{"type":"command_execution","command":"ls","aggregated_output":"x","exit_code":2}}`))
	if ev == nil || ev.Type != EvToolResult || ev.Text != "exit 2\nx" {
		t.Fatalf("command: %+v", ev)
	}
	_, _, usage := parseCodex([]byte(`{"type":"turn.completed","usage":{"input_tokens":1}}`))
	if usage == nil {
		t.Fatal("usage missing")
	}
}

func TestCodexArgsResume(t *testing.T) {
	for _, spec := range []Spec{{}, {SessionID: "th1"}, {ForkFrom: "th1"}} {
		spec.Workdir, spec.Prompt = "/w", "--sandbox"
		args := (&Codex{}).args(spec)
		expected := []string{"exec", "--json", "--skip-git-repo-check", "-C", "/w"}
		if spec.SessionID != "" {
			expected = append(expected, "resume", "th1")
		} else if spec.ForkFrom != "" {
			expected = append(expected, "fork", "th1")
		}
		if !slices.Equal(args, append(expected, "--", spec.Prompt)) {
			t.Fatalf("unexpected overrides %v", args)
		}
	}
	runtime := &Codex{Sandbox: "workspace-write"}
	if args := runtime.args(Spec{}); !slices.Contains(args, "workspace-write") {
		t.Fatal(args)
	}
	if args := runtime.args(Spec{ReadOnly: true}); !slices.Contains(args, "read-only") || !slices.Contains(args, `approval_policy="never"`) || slices.Contains(args, "workspace-write") {
		t.Fatal(args)
	}
}

func TestHookSettings(t *testing.T) {
	for version, supported := range map[string]bool{
		"2.1.294 (Claude Code)": false,
		"2.1.295 (Claude Code)": true,
		"2.1.322 (Claude Code)": true,
		"2.2.0 (Claude Code)":   true,
		"2.1.322 (other)":       false,
		"":                      false,
	} {
		if supportsDirectHook(version) != supported {
			t.Error(version)
		}
	}
	const exe = `D:\小刺 & Test's Folder\lifeagent.exe`
	for _, spec := range []Spec{{HookCommand: exe, HookArgs: []string{"hook"}}, {HookCommand: "fixture hook"}} {
		b, err := (&ClaudeCode{}).hookSettings(spec)
		if err != nil {
			t.Fatal(err)
		}
		var config struct {
			Hooks map[string][]struct {
				Matcher string
				Hooks   []struct {
					Command   string
					Args      []string
					OnFailure string
					Timeout   int
				}
			}
		}
		if err := json.Unmarshal(b, &config); err != nil {
			t.Fatal(err)
		}
		rule := config.Hooks["PreToolUse"][0]
		hook := rule.Hooks[0]
		if rule.Matcher != "*" || hook.Command != spec.HookCommand || !slices.Equal(hook.Args, spec.HookArgs) || hook.OnFailure != "block" || hook.Timeout != 1860 {
			t.Fatal(string(b))
		}
	}
	if got := toolInput("PowerShell", map[string]any{"command": "Get-Content '工作台'"}); got != "Get-Content '工作台'" {
		t.Fatal(got)
	}
}
