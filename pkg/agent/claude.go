package agent

import (
	"context"
	"crypto/rand"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/yintamaa/life-agent/pkg/toolcmd"
)

// ClaudeCode drives `claude -p --output-format stream-json`.
type ClaudeCode struct {
	Path           string
	PermissionMode string
	HookTimeout    time.Duration // how long a tool call may wait for a human
}

func (c *ClaudeCode) Name() string { return "claude-code" }

func (c *ClaudeCode) path() string {
	if c.Path == "" {
		return "claude"
	}
	return c.Path
}

func (c *ClaudeCode) Detect(ctx context.Context) (string, error) { return version(ctx, c.path()) }

// NewSessionID returns a random UUIDv4 (Claude's --session-id requires one).
func NewSessionID() string {
	var b [16]byte
	_, _ = rand.Read(b[:])
	b[6] = b[6]&0x0f | 0x40
	b[8] = b[8]&0x3f | 0x80
	return fmt.Sprintf("%x-%x-%x-%x-%x", b[0:4], b[4:6], b[6:8], b[8:10], b[10:16])
}

// ClaudeHookSettings builds one command hook. Explicit arguments keep
// native paths intact even when Git Bash and PowerShell are both installed.
func ClaudeHookSettings(event, command string, args []string, seconds int) ([]byte, error) {
	hook := map[string]any{"type": "command", "command": command, "timeout": seconds}
	if args != nil {
		hook["args"] = args
	}
	if event == "PreToolUse" {
		hook["onFailure"] = "block"
	}
	return json.Marshal(map[string]any{"hooks": map[string]any{
		event: []any{map[string]any{"matcher": "*", "hooks": []any{hook}}},
	}})
}

func (c *ClaudeCode) hookSettings(spec Spec) ([]byte, error) {
	timeout := c.HookTimeout
	if timeout == 0 {
		timeout = 30 * time.Minute
	}
	return ClaudeHookSettings("PreToolUse", spec.HookCommand, spec.HookArgs, int(timeout.Seconds())+60)
}

// PreToolUse onFailure=block is available from Claude Code 2.1.295.
// A CLI that ignores direct arguments must not run the hook as a shell string.
func supportsDirectHook(v string) bool {
	var major, minor, patch int
	if !cliVersion["claude-code"].MatchString(v) {
		return false
	}
	if _, err := fmt.Sscanf(v, "%d.%d.%d", &major, &minor, &patch); err != nil {
		return false
	}
	return major > 2 || major == 2 && (minor > 1 || minor == 1 && patch >= 295)
}

// Run implements Runtime. spec.SessionID: empty → a new session is created
// with a fresh id (reported via EvSession); otherwise the turn resumes it.
func (c *ClaudeCode) Run(ctx context.Context, spec Spec, emit func(Event)) error {
	if spec.ReadOnly && spec.HookCommand == "" {
		return errors.New("Claude Code 只读任务缺少权限钩子")
	}
	if spec.HookArgs != nil {
		v, err := c.Detect(ctx)
		if err != nil {
			return err
		}
		if !supportsDirectHook(v) {
			return errors.New("当前 Claude Code 不能确认审批钩子失败时阻止执行，请升级到 2.1.295 或更新版本后重试")
		}
	}
	stream := spec.PublishInput != nil || spec.Approve != nil
	args := []string{"-p", "--output-format", "stream-json", "--verbose"}
	if c.PermissionMode != "" {
		args = append(args, "--permission-mode", c.PermissionMode)
	}
	if stream {
		args = append(args, "--input-format", "stream-json")
	}
	if spec.HookCommand != "" {
		args = append(args, "--permission-prompts", "none")
	} else if spec.Approve != nil {
		args = append(args, "--permission-prompt-tool", "stdio")
	}
	if spec.ForkFrom != "" {
		args = append(args, "--resume", spec.ForkFrom, "--fork-session")
	} else if spec.SessionID == "" {
		id := NewSessionID()
		args = append(args, "--session-id", id)
		emit(Event{Type: EvSession, SessionID: id, At: time.Now()})
	} else {
		args = append(args, "--resume", spec.SessionID)
	}
	if spec.Model != "" {
		args = append(args, "--model", spec.Model)
	}
	if spec.Effort != "" {
		args = append(args, "--effort", spec.Effort)
	}
	if spec.HookCommand != "" {
		settings, err := c.hookSettings(spec)
		if err != nil {
			return err
		}
		f, err := os.CreateTemp("", "lifeagent-claude-*.json")
		if err != nil {
			return err
		}
		defer os.Remove(f.Name())
		if _, err := f.Write(settings); err != nil {
			f.Close()
			return err
		}
		f.Close()
		args = append(args, "--settings", f.Name())
	}
	if !stream {
		args = append(args, "--", spec.Prompt)
	}
	cmd := toolcmd.CommandContext(ctx, c.path(), args...)
	cmd.Dir = spec.Workdir
	cmd.Env = append(os.Environ(), spec.Env...)
	var result *Event
	consume := func(line []byte) {
		for _, ev := range parseClaude(line) {
			ev.At = time.Now()
			if ev.Type == EvResult {
				e := ev
				result = &e
				continue
			}
			emit(ev)
		}
	}
	var err error
	if stream {
		err = runInputs(ctx, cmd, spec, consume)
	} else {
		err = runJSONL(ctx, cmd, consume)
	}
	if result == nil {
		result = &Event{Type: EvResult, At: time.Now()}
	}
	if err != nil {
		result.IsError = true
		if result.Text == "" {
			result.Text = err.Error()
		}
	}
	emit(*result)
	return err
}

type claudeControl struct {
	Type, Subtype string
	ID            string `json:"request_id"`
	Request       struct {
		Subtype string
		Tool    string `json:"tool_name"`
		Input   json.RawMessage
		Reason  string `json:"decision_reason"`
	}
}

func (control claudeControl) response(ctx context.Context, spec Spec) any {
	request := control.Request
	decision := map[string]any{"behavior": "deny", "message": "操作未获批准"}
	var fields map[string]json.RawMessage
	if spec.Approve != nil && !spec.ReadOnly && spec.HookCommand == "" && request.Subtype == "can_use_tool" &&
		strings.TrimSpace(request.Tool) != "" && request.Tool != "AskUserQuestion" && request.Tool != "ExitPlanMode" &&
		json.Unmarshal(request.Input, &fields) == nil && len(fields) > 0 {
		detail := string(request.Input)
		if request.Tool == "Bash" {
			var command string
			if json.Unmarshal(fields["command"], &command) != nil || strings.TrimSpace(command) == "" {
				detail = ""
			}
		}
		if detail != "" && ctx.Err() == nil && spec.Approve(ctx, request.Tool, detail, request.Reason) && ctx.Err() == nil {
			decision = map[string]any{"behavior": "allow", "updatedInput": request.Input}
		}
	}
	return map[string]any{"type": "control_response", "response": map[string]any{
		"subtype": "success", "request_id": control.ID, "response": decision,
	}}
}

// parseClaude maps one stream-json line to zero or more Events.
func parseClaude(line []byte) []Event {
	var v struct {
		Type       string   `json:"type"`
		Subtype    string   `json:"subtype"`
		SessionID  string   `json:"session_id"`
		Result     string   `json:"result"`
		IsError    bool     `json:"is_error"`
		CostUSD    *float64 `json:"total_cost_usd"`
		Usage      json.RawMessage
		ModelUsage json.RawMessage
		Message    struct {
			Content json.RawMessage `json:"content"`
		} `json:"message"`
	}
	if json.Unmarshal(line, &v) != nil {
		return nil
	}
	switch v.Type {
	case "system":
		if v.Subtype == "init" && v.SessionID != "" {
			return []Event{{Type: EvSession, SessionID: v.SessionID}}
		}
	case "result":
		result := Event{Type: EvResult, Text: v.Result, IsError: v.IsError, SessionID: v.SessionID, Usage: uncachedUsage(v.Usage)}
		if v.CostUSD != nil && *v.CostUSD >= 0 {
			result.CostUSD = *v.CostUSD
			result.CostReported = true
		}
		var models map[string]json.RawMessage
		if json.Unmarshal(v.ModelUsage, &models) == nil && len(models) == 1 {
			for model := range models {
				result.Model = model
			}
		}
		return []Event{result}
	case "assistant", "user":
		var blocks []map[string]any
		if json.Unmarshal(v.Message.Content, &blocks) != nil {
			return nil // plain string content (user prompt echo)
		}
		return claudeBlocks(blocks)
	}
	return nil
}

// claudeBlocks maps the content blocks of one Claude message to Events.
func claudeBlocks(blocks []map[string]any) []Event {
	var out []Event
	for _, b := range blocks {
		str := func(k string) string { s, _ := b[k].(string); return s }
		switch str("type") {
		case "text":
			if t := str("text"); t != "" {
				out = append(out, Event{Type: EvText, Text: t})
			}
		case "thinking":
			if t := str("thinking"); t != "" {
				out = append(out, Event{Type: EvThinking, Text: clip(t, 2000)})
			}
		case "tool_use":
			out = append(out, Event{Type: EvTool, Tool: str("name"), Input: toolInput(str("name"), b["input"]), CallID: str("id")})
		case "tool_result":
			out = append(out, Event{Type: EvToolResult, Text: clip(toolResultText(b["content"]), 2000), IsError: b["is_error"] == true, CallID: str("tool_use_id")})
		}
	}
	return out
}

// toolInput renders the most useful part of a tool call for humans.
func toolInput(tool string, in any) string {
	m, _ := in.(map[string]any)
	pick := func(keys ...string) string {
		for _, k := range keys {
			if s, ok := m[k].(string); ok && s != "" {
				return s
			}
		}
		return ""
	}
	var s string
	switch tool {
	case "Bash", "PowerShell":
		s = pick("command")
	case "Read", "Write", "Edit", "MultiEdit", "NotebookEdit":
		s = pick("file_path", "notebook_path")
	case "Grep", "Glob":
		s = pick("pattern")
	case "WebFetch":
		s = pick("url")
	case "WebSearch":
		s = pick("query")
	case "Task", "Agent":
		s = pick("description", "prompt")
	}
	if s == "" {
		return compactJSON(in, 500)
	}
	if tool == "Read" || tool == "Write" || tool == "Edit" {
		s = filepath.Clean(s)
	}
	return clip(s, 500)
}

func toolResultText(c any) string {
	switch t := c.(type) {
	case string:
		return t
	case []any:
		var s string
		for _, x := range t {
			if m, ok := x.(map[string]any); ok {
				if txt, ok := m["text"].(string); ok {
					s += txt
				}
			}
		}
		return s
	}
	return ""
}
