package agent

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"regexp"
	"strings"
	"time"

	"github.com/yintamaa/life-agent/pkg/toolcmd"
)

// Agy uses the installed Antigravity CLI. Authentication stays with agy.
type Agy struct{ Path, ConfigDir string }

func (*Agy) Name() string { return "agy" }
func (a *Agy) path() string {
	if a.Path != "" {
		return a.Path
	}
	return "agy"
}
func (a *Agy) Detect(ctx context.Context) (string, error) { return version(ctx, a.path()) }

var ValidAgyID = regexp.MustCompile(`^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$`).MatchString

func (a *Agy) Run(ctx context.Context, s Spec, emit func(Event)) error {
	if s.ReadOnly || s.ForkFrom != "" {
		return errors.New("agy 不支持只读任务或无交互分支")
	}
	args := []string{"--disable-slash-commands", "--output-format", "stream-json"}
	if s.Model != "" {
		args = append(args, "--model", s.Model)
	}
	if s.Effort != "" {
		args = append(args, "--effort", s.Effort)
	}
	if s.SessionID != "" {
		if !ValidAgyID(s.SessionID) {
			return errors.New("无效的 agy 会话 ID")
		}
		args = append(args, "--conversation", s.SessionID)
	}
	cmd := toolcmd.CommandContext(ctx, a.path(), append(args, "--print="+s.Prompt)...)
	cmd.Dir = s.Workdir
	cmd.Env = os.Environ()
	if a.ConfigDir != "" {
		cmd.Env = append(cmd.Env, "ANTIGRAVITY_CLI_CONFIG_DIR="+a.ConfigDir)
	}
	var id, answer, status string
	var usage *TokenUsage
	var invalid bool
	err := runJSONL(ctx, cmd, func(line []byte) {
		var v struct {
			Event          string
			ConversationID string `json:"conversation_id"`
			Step           struct {
				Type string `json:"step_type"`
				Text string `json:"text_delta"`
			} `json:"step_update"`
			Result struct {
				ID               string `json:"conversation_id"`
				Status, Response string
				Usage            json.RawMessage
			}
		}
		if invalid || json.Unmarshal(line, &v) != nil {
			return
		}
		sid := v.ConversationID
		if v.Event == "result" {
			sid = v.Result.ID
		}
		if sid != "" {
			if !ValidAgyID(sid) || (id != "" && id != sid) || (s.SessionID != "" && s.SessionID != sid) {
				invalid = true
				return
			}
			if id == "" {
				id = sid
				emit(Event{Type: EvSession, SessionID: id})
			}
		}
		switch v.Event {
		case "step_update":
			if v.Step.Type == "agent_response" && v.Step.Text != "" {
				emit(Event{Type: EvText, Text: v.Step.Text})
			}
		case "result":
			status, answer = v.Result.Status, v.Result.Response
			usage = uncachedUsage(v.Result.Usage)
		}
	})
	if (err != nil && (strings.Contains(strings.ToLower(err.Error()), "verify your account") || strings.Contains(err.Error(), "accounts.google.com"))) || strings.Contains(answer, "Verification Required") {
		err = errors.New("agy 需要 Google 账号验证，请在本机运行 agy login")
		answer = err.Error()
	}
	if err == nil {
		switch {
		case invalid || id == "":
			err = errors.New("agy 未返回匹配的会话 ID")
		case status == "":
			err = errors.New("agy 未返回完整结果")
		case status != "SUCCESS":
			err = fmt.Errorf("agy 返回 %s", status)
		}
	}
	if err != nil && answer == "" {
		answer = err.Error()
	}
	if invalid || id == "" {
		usage = nil
	}
	emit(Event{Type: EvResult, Text: answer, IsError: err != nil, Usage: usage})
	return err
}

// ParseAgyTranscript exposes only explicit prompts and visible replies.
// USER_INPUT can have environment metadata after the closing tag.
func ParseAgyTranscript(line []byte) TranscriptLine {
	var v struct {
		Type, Source, Content string
		At                    time.Time         `json:"created_at"`
		Calls                 []json.RawMessage `json:"tool_calls"`
	}
	if json.Unmarshal(line, &v) != nil {
		return TranscriptLine{}
	}
	l := TranscriptLine{At: v.At}
	switch v.Type {
	case "USER_INPUT":
		if v.Source != "USER_EXPLICIT" {
			return l
		}
		text := strings.TrimSpace(v.Content)
		if body, ok := strings.CutPrefix(text, "<USER_REQUEST>"); ok {
			request, _, closed := strings.Cut(body, "</USER_REQUEST>")
			if !closed {
				return l
			}
			text = request
		}
		l.TurnStart = true
		l.Events = []Event{{Type: EvUser, Text: clip(text, 4000), At: v.At}}
	case "PLANNER_RESPONSE":
		if v.Content != "" {
			l.TurnEnd = len(v.Calls) == 0
			l.Events = []Event{{Type: EvText, Text: clip(v.Content, 16000), At: v.At}}
		}
	case "ERROR_MESSAGE":
		l.TurnEnd = true
	}
	return l
}

var agyRow = regexp.MustCompile(`^([A-Za-z0-9][A-Za-z0-9._:/+-]*)(?:\t+| {2,})(\S.*)$`)
var agyColor = regexp.MustCompile(`\x1b\[[0-9;]*m`)

// AgyModels parses the CLI table without exposing arbitrary output or login URLs.
func AgyModels(raw string) [][2]string {
	var models [][2]string
	seen := map[string]bool{"id": true, "name": true, "model": true}
	for _, line := range strings.Split(agyColor.ReplaceAllString(raw, ""), "\n") {
		m := agyRow.FindStringSubmatch(strings.TrimSpace(line))
		if m == nil || seen[strings.ToLower(m[1])] || strings.HasSuffix(m[1], ":") || strings.Contains(m[2], "://") {
			continue
		}
		seen[strings.ToLower(m[1])] = true
		models = append(models, [2]string{m[1], m[2]})
	}
	return models
}
