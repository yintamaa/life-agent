package agent

import (
	"context"
	"encoding/json"
	"errors"
	"os/exec"
	"strings"
	"time"
)

// Trae uses the official non-interactive CLI. Authentication stays on the node.
type Trae struct{ Path string }

func (*Trae) Name() string { return "traecli" }
func (t *Trae) path() string {
	if t.Path == "" {
		return "traecli"
	}
	return t.Path
}
func (t *Trae) Detect(ctx context.Context) (string, error) {
	v, err := version(ctx, t.path())
	if err == nil && !strings.HasPrefix(v, "traecli ") && !strings.HasPrefix(v, "traex ") {
		return "", errors.New("需要独立 TRAE CLI，编辑器启动器不支持执行任务")
	}
	return v, err
}
func (t *Trae) Run(ctx context.Context, s Spec, emit func(Event)) error {
	if s.ReadOnly || s.ForkFrom != "" || s.Effort != "" || s.PublishInput != nil {
		return errors.New("TRAE CLI 仅支持普通任务和原会话追问")
	}
	args := []string{"exec", "--json", "--sandbox", "workspace-write", "-C", s.Workdir}
	if s.Model != "" {
		args = append(args, "-m", s.Model)
	}
	if s.SessionID != "" {
		if !ValidAgyID(s.SessionID) {
			return errors.New("无效的 TRAE 会话标识")
		}
		args = append(args, "resume", s.SessionID)
	}
	cmd := exec.CommandContext(ctx, t.path(), append(args, "-")...)
	cmd.Stdin = strings.NewReader(s.Prompt)
	cmd.Dir = s.Workdir
	turn := traeTurn{expected: s.SessionID}
	err := runJSONL(ctx, cmd, func(line []byte) { turn.consume(line, emit) })
	if ctx.Err() != nil {
		return ctx.Err()
	}
	if err != nil {
		if strings.Contains(err.Error(), "authentication required") || strings.Contains(err.Error(), "traecli login") {
			return errors.New("TRAE CLI 尚未登录，请在执行电脑运行 traecli login，登录后再试")
		}
		return errors.New("TRAE CLI 执行失败，请检查登录状态、工具版本与项目权限")
	}
	return turn.finish(emit)
}

type traeTurn struct {
	expected, id, answer string
	failed, complete     bool
}

func (t *traeTurn) consume(line []byte, emit func(Event)) {
	var envelope struct{ Type string }
	if json.Unmarshal(line, &envelope) != nil || t.failed {
		return
	}
	switch envelope.Type {
	case "turn.completed":
		t.complete = true
	case "turn.failed", "error":
		t.failed = true
		return
	}
	event, answer, _ := parseCodex(line)
	if event == nil {
		return
	}
	if event.Type == EvSession {
		if !ValidAgyID(event.SessionID) || (t.id != "" && event.SessionID != t.id) || (t.expected != "" && event.SessionID != t.expected) {
			t.failed = true
			return
		}
		t.id = event.SessionID
	}
	if event.Type == EvThinking || t.id == "" {
		return
	}
	if answer != "" {
		t.answer = answer
	}
	event.At = time.Now()
	emit(*event)
}
func (t *traeTurn) finish(emit func(Event)) error {
	if t.failed || !t.complete || t.id == "" || strings.TrimSpace(t.answer) == "" {
		return errors.New("TRAE CLI 没有返回匹配会话的完整回复，请检查原会话")
	}
	emit(Event{Type: EvResult, Text: t.answer, At: time.Now()})
	return nil
}
