package agent

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os/exec"
	"strings"
	"time"

	"github.com/yintamaa/life-agent/pkg/toolcmd"
)

// T3 submits an explicit turn to a running T3 Code server. Server-side
// execution may outlive the local CLI, so never retry an ambiguous submission.
type T3 struct{ Path, Provider string }

func (*T3) Name() string { return "t3" }
func (t *T3) path() string {
	if t.Path == "" {
		return "t3"
	}
	return t.Path
}
func (t *T3) Detect(ctx context.Context) (string, error) {
	v, err := version(ctx, t.path())
	if err == nil && !strings.HasPrefix(v, "t3 v") {
		return "", errors.New("请检查 T3 Code 命令路径")
	}
	return v, err
}
func (t *T3) project(ctx context.Context, s Spec) error {
	ctx, cancel := context.WithTimeout(ctx, 20*time.Second)
	defer cancel()
	if s.SessionID == "" {
		cmd := toolcmd.CommandContext(ctx, t.path(), "project", "add", s.Workdir)
		cmd.Dir = s.Workdir
		var diag strings.Builder
		// T3 v0.1.11 reports an already registered workspace on stdout.
		// Use the same bounded writer for both pipes, including older CLIs.
		cmd.Stderr = &limitedWriter{w: &diag, n: 2048}
		cmd.Stdout = cmd.Stderr
		if err := cmd.Run(); err != nil && !strings.Contains(diag.String(), "ProjectAlreadyExistsError") {
			return errors.New("无法登记项目，请确认 T3 Code 服务已启动且能访问此工作区")
		}
		return nil
	}
	cmd := toolcmd.CommandContext(ctx, t.path(), "thread", "list", "--project", s.Workdir, "--json")
	cmd.Dir = s.Workdir
	out, err := cmd.Output()
	var list []struct {
		ID     string `json:"threadId"`
		Status string
	}
	if err != nil || json.Unmarshal(out, &list) != nil {
		return errors.New("不能确认 T3 Code 项目，请先检查服务和项目路径")
	}
	for _, item := range list {
		if item.ID != s.SessionID {
			continue
		}
		switch item.Status {
		case "completed", "idle", "interrupted", "failed", "cancelled", "rolled_back":
			return nil
		default:
			return errors.New("T3 线程仍在运行或等待处理，请在 T3 Code 检查后继续")
		}
	}
	return errors.New("此 T3 线程不在当前项目中，未发送")
}
func (t *T3) Run(ctx context.Context, s Spec, emit func(Event)) error {
	if s.ReadOnly || s.ForkFrom != "" || s.Effort != "" || s.PublishInput != nil {
		return errors.New("T3 Code 不支持只读、分支、推理强度或轮中追加")
	}
	if err := t.project(ctx, s); err != nil {
		return err
	}
	args := []string{"thread", "start", "--json", "--wait"}
	if s.SessionID != "" {
		args = []string{"thread", "send", "--json", "--wait", s.SessionID, "-"}
	} else {
		if s.Model != "" {
			provider := t.Provider
			if provider == "" {
				provider = "codex"
			}
			args = append(args, "--provider", provider, "--model", s.Model)
		}
		args = append(args, s.Workdir, "-")
	}
	cmd := toolcmd.CommandContext(ctx, t.path(), args...)
	cmd.Dir = s.Workdir
	cmd.Stdin = strings.NewReader(s.Prompt)
	out, err := cmd.Output()
	if ctx.Err() != nil {
		return fmt.Errorf("已停止等待，T3 Code 可能仍在执行，请在原线程检查：%w", ctx.Err())
	}
	return t3Result(out, err, s.SessionID, emit)
}

func t3Result(out []byte, runErr error, expected string, emit func(Event)) error {
	// A new thread can be rejected before it exists. Never infer this from
	// a failed follow-up or ignore a receipt in favor of console diagnostics.
	if exit, ok := runErr.(*exec.ExitError); ok && expected == "" && len(out) == 0 {
		diagnostic := strings.TrimSpace(string(exit.Stderr))
		switch {
		case strings.HasPrefix(diagnostic, "Model ") && strings.Contains(diagnostic, " is not advertised by provider "):
			return errors.New("T3 当前服务不提供这个模型，请在新建会话选择可用的模型 ID，或核对节点的 t3.model 和 t3.provider")
		case strings.Contains(diagnostic, "no default model"):
			return errors.New("T3 项目没有默认模型，请在新建会话的「模型」中填写模型 ID，或在节点配置 t3.model 和 t3.provider")
		}
	}

	var result struct {
		ThreadID             string `json:"threadId"`
		RunID                string `json:"runId"`
		Status, Reply, Error string
		Usage                json.RawMessage
	}
	if json.Unmarshal(out, &result) != nil || result.ThreadID == "" || result.RunID == "" || strings.HasPrefix(result.ThreadID, "-") || (expected != "" && result.ThreadID != expected) {
		return errors.New("未收到匹配的 T3 线程回执，请先在 T3 Code 核对，避免重复提交")
	}
	emit(Event{Type: EvSession, SessionID: result.ThreadID, At: time.Now()})
	if runErr != nil || result.Status != "completed" || strings.TrimSpace(result.Reply) == "" || result.Error != "" {
		if result.Status == "waiting" {
			return errors.New("T3 正在等待确认，请在 T3 Code 原线程处理")
		}
		if strings.Contains(result.Error, "401") {
			return errors.New("T3 模型服务未通过认证，请在执行电脑检查模型登录")
		}
		return errors.New("T3 未返回成功的回复，请在 T3 Code 原线程检查模型和执行结果")
	}
	emit(Event{Type: EvText, Text: result.Reply, At: time.Now()})
	event := Event{Type: EvResult, Text: result.Reply, At: time.Now()}
	var counts struct {
		nativeCounts
		UsageStatus string
		Models      []string
	}
	if json.Unmarshal(result.Usage, &counts) == nil && counts.UsageStatus == "complete" {
		event.Usage = counts.usage()
		if len(counts.Models) == 1 {
			event.Model = counts.Models[0]
		}
	}
	emit(event)
	return nil
}
