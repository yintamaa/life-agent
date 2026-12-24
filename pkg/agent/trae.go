package agent

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"time"

	"github.com/yintamaa/life-agent/pkg/toolcmd"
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

func PublicTraeCandidate(path string) bool {
	base := strings.ToLower(filepath.Base(path))
	if runtime.GOOS == "windows" && base == "traecli.cmd" {
		// The public Windows installer also uses the shared binary name.
		// Only accept that specific wrapper with a public channel marker.
		inputs, err := toolcmd.Inputs(path)
		if err != nil || len(inputs) == 0 {
			return false
		}
		target := inputs[len(inputs)-1]
		if strings.EqualFold(filepath.Base(target), "traex.exe") {
			if !strings.EqualFold(filepath.Dir(target), filepath.Dir(path)) {
				return false
			}
			marker := filepath.Join(filepath.Dir(path), "trae-installation.json")
			st, err := os.Lstat(marker)
			if err != nil || !st.Mode().IsRegular() || st.Size() > 4096 {
				return false
			}
			raw, err := os.ReadFile(marker)
			var install struct {
				Channel string `json:"channel"`
			}
			return err == nil && json.Unmarshal(raw, &install) == nil && install.Channel == "public"
		}
		return PublicTraeName(target)
	}
	return PublicTraeName(path)
}

// PublicTraeName is the metadata-only check for offline diagnostics.
func PublicTraeName(path string) bool {
	base := strings.ToLower(filepath.Base(path))
	switch filepath.Ext(base) {
	case ".exe", ".cmd", ".bat", ".js", ".mjs", ".cjs":
		base = strings.TrimSuffix(base, filepath.Ext(base))
	}
	switch base {
	case "coco", "traex", "trae", "trae-cn", "marscode":
		return false
	}
	return true
}

func (t *Trae) Detect(ctx context.Context) (string, error) {
	path, err := exec.LookPath(t.path())
	if err != nil {
		return "", errors.New("请安装公网版 TRAE CLI 并检查 traecli 路径")
	}
	real, err := filepath.EvalSymlinks(path)
	if err != nil {
		return "", errors.New("无法确认公网版 TRAE CLI 路径")
	}
	if !PublicTraeCandidate(path) || !PublicTraeCandidate(real) {
		return "", errors.New("当前命令不是公网版 TRAE CLI，请检查 traecli 路径")
	}
	v, err := version(ctx, t.path())
	if err == nil && !strings.HasPrefix(v, "traecli ") {
		return "", errors.New("需要公网独立版 TRAE CLI，请检查 traecli 路径")
	}
	return v, err
}

// CheckLogin never captures account information or opens a login flow.
func (t *Trae) CheckLogin(ctx context.Context) error {
	if _, err := t.Detect(ctx); err != nil {
		return err
	}
	ctx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	if err := toolcmd.CommandContext(ctx, t.path(), "login", "status").Run(); err != nil {
		if ctx.Err() != nil {
			return errors.New("暂时无法确认 TRAE CLI 登录状态，请重新检测")
		}
		return errors.New("请在运行 TRAE CLI 的电脑上执行 traecli login，登录后重新检测")
	}
	return nil
}
func (t *Trae) Run(ctx context.Context, s Spec, emit func(Event)) error {
	if s.ReadOnly || s.ForkFrom != "" || s.Effort != "" || s.PublishInput != nil {
		return errors.New("TRAE CLI 不支持只读、分支、推理强度或轮中追加")
	}
	args := []string{"exec", "--json", "-C", s.Workdir}
	if s.Model != "" {
		args = append(args, "-m", s.Model)
	}
	if s.SessionID != "" {
		if !ValidAgyID(s.SessionID) {
			return errors.New("无效的 TRAE 会话标识")
		}
		args = append(args, "resume", s.SessionID)
	}
	cmd := toolcmd.CommandContext(ctx, t.path(), append(args, "-")...)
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
	usage                *TokenUsage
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
	event, answer, usage := parseCodex(line)
	if envelope.Type == "turn.completed" {
		t.usage = ParseTokenUsage(usage)
	}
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
	emit(Event{Type: EvResult, Text: t.answer, At: time.Now(), Usage: t.usage})
	return nil
}
