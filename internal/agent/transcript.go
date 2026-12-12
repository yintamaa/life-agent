package agent

import (
	"encoding/json"
	"regexp"
	"strings"
	"time"
)

// EvUser is a prompt the person typed (transcripts of sessions they run themselves).
const EvUser = "user"

// TranscriptLine is what one line of a CLI's own session file says: the
// events to show, plus the bits that tell how the session is doing.
type TranscriptLine struct {
	Events []Event
	At     time.Time
	// Title the CLI gave the session (Claude's ai-title, or a name the user set: Custom).
	Title  string
	Custom bool
	// TurnStart / TurnEnd: a turn began (a prompt) or finished.
	TurnStart, TurnEnd bool
	TurnID             string
	// Approval: the agent asked for permission (Codex).
	Approval bool
}

// ParseClaudeTranscript reads one line of ~/.claude/projects/<dir>/<session>.jsonl.
// Sub-agent lines, injected (meta) messages and slash-command plumbing are skipped.
func ParseClaudeTranscript(line []byte) TranscriptLine {
	var v struct {
		Type        string    `json:"type"`
		Timestamp   time.Time `json:"timestamp"`
		IsMeta      bool      `json:"isMeta"`
		IsSidechain bool      `json:"isSidechain"`
		AITitle     string    `json:"aiTitle"`
		CustomTitle string    `json:"customTitle"`
		Message     struct {
			Content json.RawMessage `json:"content"`
		} `json:"message"`
	}
	var out TranscriptLine
	if json.Unmarshal(line, &v) != nil {
		return out
	}
	out.At = v.Timestamp
	switch v.Type {
	case "ai-title":
		out.Title = clip(v.AITitle, 80)
	case "custom-title":
		out.Title, out.Custom = clip(v.CustomTitle, 80), true
	case "assistant", "user":
		if v.IsSidechain || v.IsMeta {
			return out
		}
		var prompt string
		if json.Unmarshal(v.Message.Content, &prompt) == nil {
			if v.Type == "user" && isPrompt(prompt) {
				out.Events = []Event{{Type: EvUser, Text: clip(prompt, 4000)}}
				out.TurnStart = true
			}
			break
		}
		var blocks []map[string]any
		if json.Unmarshal(v.Message.Content, &blocks) != nil {
			break
		}
		if v.Type == "user" {
			// A prompt with attachments comes as text blocks; tool results come back as user lines too.
			var text []string
			var rest []map[string]any
			for _, b := range blocks {
				if t, _ := b["text"].(string); b["type"] == "text" {
					if isPrompt(t) {
						text = append(text, t)
					}
					continue
				}
				rest = append(rest, b)
			}
			if len(text) > 0 {
				out.Events = append(out.Events, Event{Type: EvUser, Text: clip(strings.Join(text, "\n"), 4000)})
				out.TurnStart = true
			}
			blocks = rest
		}
		out.Events = append(out.Events, claudeBlocks(blocks)...)
	}
	for i := range out.Events {
		out.Events[i].At = v.Timestamp
	}
	return out
}

// injected are prefixes of text the CLIs add on the user's side of the
// conversation: slash-command plumbing, reminders, notices, Codex's context.
var injected = []string{
	"<command-", "<local-command", "<system-reminder", "<task-notification", "<bash-", "<user-memory-input",
	"<environment_context", "<user_instructions", "<turn_aborted", "<user_shell_command", "# AGENTS.md", "[Request interrupted",
}

// isPrompt: text a person typed (a paste included), not something the CLI injected.
func isPrompt(s string) bool {
	s = strings.TrimSpace(s)
	if s == "" {
		return false
	}
	for _, p := range injected {
		if strings.HasPrefix(s, p) {
			return false
		}
	}
	return true
}

// ParseCodexRollout reads one line of ~/.codex/sessions/…/rollout-*.jsonl.
func ParseCodexRollout(line []byte) TranscriptLine {
	var v struct {
		Timestamp time.Time       `json:"timestamp"`
		Type      string          `json:"type"`
		Payload   json.RawMessage `json:"payload"`
	}
	var out TranscriptLine
	if json.Unmarshal(line, &v) != nil {
		return out
	}
	out.At = v.Timestamp
	var p struct {
		TurnID  string `json:"turn_id"`
		Type    string `json:"type"`
		Role    string `json:"role"`
		Content []struct {
			Type string `json:"type"`
			Text string `json:"text"`
		} `json:"content"`
		Name      string          `json:"name"`
		CallID    string          `json:"call_id"`
		Arguments string          `json:"arguments"`
		Input     string          `json:"input"`
		Output    json.RawMessage `json:"output"`
		Summary   []struct {
			Text string `json:"text"`
		} `json:"summary"`
	}
	if json.Unmarshal(v.Payload, &p) != nil {
		return out
	}
	switch v.Type {
	case "event_msg":
		switch {
		case p.Type == "task_started":
			out.TurnID = p.TurnID
			out.TurnStart = true
		case p.Type == "task_complete" || p.Type == "turn_aborted":
			out.TurnEnd = true
		case strings.HasSuffix(p.Type, "approval_request"):
			out.Approval = true
		}
	case "response_item":
		var ev *Event
		switch p.Type {
		case "message":
			var parts []string
			for _, c := range p.Content {
				if c.Text != "" {
					parts = append(parts, c.Text)
				}
			}
			t := strings.Join(parts, "\n")
			switch {
			case p.Role == "assistant" && strings.TrimSpace(t) != "":
				ev = &Event{Type: EvText, Text: t}
			case p.Role == "user" && isPrompt(t):
				ev = &Event{Type: EvUser, Text: clip(t, 4000)}
			}
		case "function_call":
			ev = codexCall(p.Name, p.Arguments)
		case "custom_tool_call":
			if p.Name == "apply_patch" {
				ev = &Event{Type: EvTool, Tool: "edit", Input: patchFiles(p.Input)}
			} else {
				ev = &Event{Type: EvTool, Tool: p.Name, Input: clip(p.Input, 500)}
			}
		case "local_shell_call":
			ev = &Event{Type: EvTool, Tool: "shell", Input: clip(shellCommand(v.Payload), 500)}
		case "function_call_output", "custom_tool_call_output":
			ev = &Event{Type: EvToolResult, Text: clip(codexOutput(p.Output), 2000)}
		case "reasoning":
			var parts []string
			for _, s := range p.Summary {
				parts = append(parts, s.Text)
			}
			if t := strings.TrimSpace(strings.Join(parts, "\n")); t != "" {
				ev = &Event{Type: EvThinking, Text: clip(t, 2000)}
			}
		}
		if ev != nil {
			if ev.Type == EvTool || ev.Type == EvToolResult {
				ev.CallID = p.CallID
			}
			ev.At = v.Timestamp
			out.Events = []Event{*ev}
		}
	}
	return out
}

func codexCall(name, args string) *Event {
	switch name {
	case "shell", "exec_command", "local_shell", "container.exec":
		return &Event{Type: EvTool, Tool: "shell", Input: clip(shellCommand(json.RawMessage(args)), 500)}
	case "apply_patch":
		var a struct {
			Input string `json:"input"`
		}
		_ = json.Unmarshal([]byte(args), &a)
		return &Event{Type: EvTool, Tool: "edit", Input: patchFiles(a.Input)}
	}
	return &Event{Type: EvTool, Tool: name, Input: clip(args, 500)}
}

// shellCommand pulls the command out of {"command": "…"} or {"command": ["bash", "-lc", "…"]}
// (also nested under "action" for local_shell_call).
func shellCommand(raw json.RawMessage) string {
	var v struct {
		Command json.RawMessage `json:"command"`
		Cmd     string          `json:"cmd"`
		Action  *struct {
			Command json.RawMessage `json:"command"`
		} `json:"action"`
	}
	if json.Unmarshal(raw, &v) != nil {
		return string(raw)
	}
	c := v.Command
	if len(c) == 0 && v.Action != nil {
		c = v.Action.Command
	}
	var s string
	if json.Unmarshal(c, &s) == nil {
		return s
	}
	var argv []string
	if json.Unmarshal(c, &argv) == nil && len(argv) > 0 {
		if len(argv) >= 3 && (argv[1] == "-lc" || argv[1] == "-c") {
			return argv[len(argv)-1]
		}
		return strings.Join(argv, " ")
	}
	if v.Cmd != "" {
		return v.Cmd
	}
	return string(raw)
}

var patchFile = regexp.MustCompile(`(?m)^\*\*\* (?:Update|Add|Delete) File: (.+)$`)

// patchFiles lists the files an apply_patch touches, as {"path": …} so work.Activity names the first.
func patchFiles(patch string) string {
	var files []string
	for _, m := range patchFile.FindAllStringSubmatch(patch, 5) {
		files = append(files, strings.TrimSpace(m[1]))
	}
	if len(files) == 0 {
		return clip(patch, 300)
	}
	b, _ := json.Marshal(map[string]any{"path": files[0], "files": files})
	return string(b)
}

func codexOutput(raw json.RawMessage) string {
	var s string
	if json.Unmarshal(raw, &s) == nil {
		return s
	}
	var parts []struct {
		Text string `json:"text"`
	}
	if json.Unmarshal(raw, &parts) == nil {
		var b strings.Builder
		for _, p := range parts {
			b.WriteString(p.Text)
		}
		return b.String()
	}
	return string(raw)
}
