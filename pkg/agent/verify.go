package agent

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"regexp"
	"strings"
	"time"

	"github.com/yintamaa/life-agent/pkg/toolcmd"
)

var cliVersion = map[string]*regexp.Regexp{
	"codex":       regexp.MustCompile(`^codex-cli [0-9]+\.[0-9]+\.[0-9]+[0-9A-Za-z.+-]*$`),
	"claude-code": regexp.MustCompile(`^[0-9]+\.[0-9]+\.[0-9]+[0-9A-Za-z.+-]* \(Claude Code\)$`),
	"agy":         regexp.MustCompile(`(?i)^(?:(?:agy|antigravity(?: cli)?)(?: version)?[: ]+)?v?[0-9]+\.[0-9]+\.[0-9]+[0-9A-Za-z.+-]*$`),
	"t3":          regexp.MustCompile(`^t3 v[0-9]+\.[0-9]+\.[0-9]+[0-9A-Za-z.+-]*$`),
	"traecli":     regexp.MustCompile(`^traecli v?[0-9]+\.[0-9]+\.[0-9]+[0-9A-Za-z.+-]*$`),
}

// Verify checks native CLI readiness without starting a turn, registering a
// project, or returning account data. T3 has no provider-independent login
// check. Its local CLI must support the thread commands used by the adapter.
func Verify(ctx context.Context, rt Runtime) (string, error) {
	ctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	v, err := rt.Detect(ctx)
	var path, configDir string
	switch cli := rt.(type) {
	case *Codex:
		path = cli.path()
	case *ClaudeCode:
		path = cli.path()
	case *Agy:
		path, configDir = cli.path(), cli.ConfigDir
	case *T3:
		path = cli.path()
	case *Trae:
		path = cli.path()
	default:
		return v, err
	}
	if ctx.Err() != nil {
		return "", errors.New("工具检测超时或已取消，请重新检测")
	}
	if err != nil || !cliVersion[rt.Name()].MatchString(v) {
		return "", errors.New("未能确认工具版本，请检查安装和命令路径后重新检测")
	}
	check := func(capture bool, args ...string) (string, bool) {
		cmd := toolcmd.CommandContext(ctx, path, args...)
		cmd.WaitDelay = 250 * time.Millisecond
		if configDir != "" {
			cmd.Env = append(os.Environ(), "ANTIGRAVITY_CLI_CONFIG_DIR="+configDir)
		}
		var out strings.Builder
		if capture {
			cmd.Stdout = &limitedWriter{w: &out, n: 64 << 10}
		}
		err := cmd.Run()
		return out.String(), err == nil
	}
	var issue string
	switch rt.Name() {
	case "codex":
		if _, ok := check(false, "login", "status"); !ok {
			issue = "无法确认 Codex 登录，请在执行电脑运行 codex login 后重新检测"
		}
	case "claude-code":
		raw, ok := check(true, "auth", "status", "--json")
		var status struct {
			LoggedIn bool `json:"loggedIn"`
		}
		if !ok || json.Unmarshal([]byte(raw), &status) != nil || !status.LoggedIn {
			issue = "无法确认 Claude Code 登录，请在执行电脑运行 claude auth login 后重新检测"
		}
	case "agy":
		if _, ok := check(false, "login", "--status"); !ok {
			issue = "无法确认 Antigravity CLI 登录，请在执行电脑运行 agy login 后重新检测"
		} else if raw, ok := check(true, "models"); !ok || len(AgyModels(raw)) == 0 {
			issue = "未找到可用模型，请在执行电脑检查 agy models 后重新检测"
		}
	case "t3":
		if raw, ok := check(true, "thread", "start", "--help"); !ok || !strings.Contains(raw, "--json") || !strings.Contains(raw, "--wait") {
			issue = "请检查 T3 Code 是否支持 thread start --json --wait 后重新检测"
		}
	case "traecli":
		if _, ok := check(false, "login", "status"); !ok {
			issue = "无法确认 TRAE CLI 登录，请在执行电脑运行 traecli login 后重新检测"
		}
	}
	if ctx.Err() != nil {
		return v, errors.New("工具检测超时或已取消，请重新检测")
	}
	if issue != "" {
		return v, errors.New(issue)
	}
	return v, nil
}
