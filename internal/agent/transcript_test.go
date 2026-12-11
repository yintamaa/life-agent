package agent

import "testing"

func TestParseClaudeTranscript(t *testing.T) {
	cases := []struct {
		name  string
		line  string
		types []string
		turn  bool
		title string
	}{
		{"prompt", `{"type":"user","timestamp":"2026-12-11T09:00:00Z","message":{"content":"修一下登录"}}`, []string{EvUser}, true, ""},
		{"paste is a prompt", `{"type":"user","message":{"content":"<pasted_content id=\"a\">日志</pasted_content> 看看"}}`, []string{EvUser}, true, ""},
		{"slash command plumbing", `{"type":"user","message":{"content":"<command-name>/clear</command-name>"}}`, nil, false, ""},
		{"meta", `{"type":"user","isMeta":true,"message":{"content":"Caveat"}}`, nil, false, ""},
		{"sub-agent", `{"type":"assistant","isSidechain":true,"message":{"content":[{"type":"text","text":"x"}]}}`, nil, false, ""},
		{"tool call and words", `{"type":"assistant","message":{"content":[{"type":"text","text":"先看看"},{"type":"tool_use","name":"Bash","input":{"command":"go test ./..."}}]}}`, []string{EvText, EvTool}, false, ""},
		{"tool result", `{"type":"user","message":{"content":[{"type":"tool_result","content":"ok","is_error":false}]}}`, []string{EvToolResult}, false, ""},
		{"prompt with an image", `{"type":"user","message":{"content":[{"type":"text","text":"这张图"},{"type":"image"}]}}`, []string{EvUser}, true, ""},
		{"title", `{"type":"ai-title","aiTitle":"登录修复"}`, nil, false, "登录修复"},
		{"noise", `{"type":"attachment"}`, nil, false, ""},
		{"garbage", `{`, nil, false, ""},
	}
	for _, c := range cases {
		l := ParseClaudeTranscript([]byte(c.line))
		var got []string
		for _, e := range l.Events {
			got = append(got, e.Type)
		}
		if len(got) != len(c.types) || l.TurnStart != c.turn || l.Title != c.title {
			t.Errorf("%s: events %v turn %v title %q", c.name, got, l.TurnStart, l.Title)
			continue
		}
		for i := range got {
			if got[i] != c.types[i] {
				t.Errorf("%s: events %v, want %v", c.name, got, c.types)
			}
		}
	}
	l := ParseClaudeTranscript([]byte(`{"type":"assistant","message":{"content":[{"type":"tool_use","name":"Edit","input":{"file_path":"/a/b/work.go"}}]}}`))
	if l.Events[0].Input != "/a/b/work.go" {
		t.Errorf("edit input %q", l.Events[0].Input)
	}
}

func TestParseCodexRollout(t *testing.T) {
	ev := func(line string) TranscriptLine { return ParseCodexRollout([]byte(line)) }
	if l := ev(`{"type":"event_msg","payload":{"type":"task_started"}}`); !l.TurnStart {
		t.Error("task_started")
	}
	if l := ev(`{"type":"event_msg","payload":{"type":"task_complete"}}`); !l.TurnEnd {
		t.Error("task_complete")
	}
	if l := ev(`{"type":"event_msg","payload":{"type":"exec_approval_request"}}`); !l.Approval {
		t.Error("approval")
	}
	if l := ev(`{"type":"response_item","payload":{"type":"message","role":"user","content":[{"type":"input_text","text":"# AGENTS.md instructions"}]}}`); len(l.Events) != 0 {
		t.Error("AGENTS.md is not a prompt")
	}
	if l := ev(`{"type":"response_item","payload":{"type":"message","role":"user","content":[{"type":"input_text","text":"跑起来"}]}}`); len(l.Events) != 1 || l.Events[0].Type != EvUser {
		t.Errorf("prompt %+v", l.Events)
	}
	if l := ev(`{"type":"response_item","payload":{"type":"message","role":"assistant","content":[{"type":"output_text","text":"好"}]}}`); len(l.Events) != 1 || l.Events[0].Text != "好" {
		t.Errorf("reply %+v", l.Events)
	}
	l := ev(`{"type":"response_item","payload":{"type":"function_call","name":"shell","arguments":"{\"command\":[\"bash\",\"-lc\",\"go test ./...\"]}"}}`)
	if len(l.Events) != 1 || l.Events[0].Tool != "shell" || l.Events[0].Input != "go test ./..." {
		t.Errorf("shell %+v", l.Events)
	}
	l = ev(`{"type":"response_item","payload":{"type":"custom_tool_call","name":"apply_patch","input":"*** Begin Patch\n*** Update File: web/app.ts\n@@\n"}}`)
	if len(l.Events) != 1 || l.Events[0].Tool != "edit" || l.Events[0].Input != `{"files":["web/app.ts"],"path":"web/app.ts"}` {
		t.Errorf("patch %+v", l.Events)
	}
	l = ev(`{"type":"response_item","payload":{"type":"function_call_output","output":[{"type":"input_text","text":"a"},{"type":"input_text","text":"b"}]}}`)
	if len(l.Events) != 1 || l.Events[0].Type != EvToolResult || l.Events[0].Text != "ab" {
		t.Errorf("output %+v", l.Events)
	}
}
