package node

import (
	"context"
	"errors"
	"os"
	"os/exec"
	"regexp"
	"strings"
	"time"

	"github.com/yintamaa/life-agent/pkg/agent"
)

// A ticket is issued only after the native runtime can accept input. It
// expires with this turn even when the task and session IDs are reused.
func (n *Node) InputTicket(taskID string) string {
	n.mu.Lock()
	defer n.mu.Unlock()
	if s := n.sessions[taskID]; s != nil {
		return s.token
	}
	return ""
}

func (n *Node) Steer(ctx context.Context, taskID, ticket, text string) error {
	n.mu.Lock()
	var send agent.LiveInput
	if s := n.sessions[taskID]; s != nil && ticket != "" && ticket == s.token {
		send = s.input
	}
	n.mu.Unlock()
	if send == nil {
		return errors.New("本轮已结束或不支持追加，请刷新后重试")
	}
	return send(ctx, text)
}

var agyRow = regexp.MustCompile(`^([A-Za-z0-9][A-Za-z0-9._:/+-]*)(?:\t+| {2,})(\S.*)$`)
var agyColor = regexp.MustCompile(`\x1b\[[0-9;]*m`)

func (n *Node) agyCatalog(ctx context.Context) ModelCatalog {
	cache := &n.agyModels
	cache.Lock()
	defer cache.Unlock()
	if time.Now().Before(cache.until) {
		return cache.result
	}
	ctx, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()
	bin := expandHome(n.cfg.Agy.Path)
	if cli, ok := n.activeRuntime("agy").(*agent.Agy); ok {
		bin = cli.Path
	}
	if bin == "" {
		bin = "agy"
	}
	cmd := exec.CommandContext(ctx, bin, "models")
	cmd.Env = append(os.Environ(), "ANTIGRAVITY_CLI_CONFIG_DIR="+n.outside.agyDir)
	cmd.WaitDelay = 500 * time.Millisecond
	raw, err := cmd.CombinedOutput()
	out := ModelCatalog{Default: n.cfg.Agy.Model}
	// Do not surface CLI output on error: account verification URLs may include tokens.
	if err == nil {
		seen := map[string]bool{"id": true, "name": true, "model": true}
		for _, line := range strings.Split(agyColor.ReplaceAllString(string(raw), ""), "\n") {
			m := agyRow.FindStringSubmatch(strings.TrimSpace(line))
			if m == nil || seen[strings.ToLower(m[1])] || strings.HasSuffix(m[1], ":") || strings.Contains(m[2], "://") {
				continue
			}
			seen[strings.ToLower(m[1])] = true
			out.Models = append(out.Models, ModelOption{ID: m[1], Name: m[2]})
		}
	}
	if ctx.Err() != nil {
		out.Warning = "agy 模型检测超时，请检查 agy 登录状态后重试。"
		return out
	}
	cache.until = time.Now().Add(5 * time.Minute)
	if len(out.Models) == 0 {
		cache.until = time.Now().Add(30 * time.Second)
		out.Warning = "未取得 agy 模型列表，可手填模型 ID。"
		if strings.Contains(strings.ToLower(string(raw)), "verify your account") || strings.Contains(string(raw), "Verification Required") {
			cache.until = time.Time{}
			out.VerificationRequired = true
			out.Warning = "agy 需要 Google 账号验证。请先在本机运行 agy login 完成验证。"
		}
	}
	cache.result = out
	return out
}
