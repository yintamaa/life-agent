package agent

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"os"
	"time"

	"github.com/yintamaa/life-agent/pkg/toolcmd"
)

type quotaReader interface {
	readQuota(context.Context, string) (Quota, error)
}

// SupportsQuota tells a host which adapters offer a read-only account query.
func SupportsQuota(rt Runtime) bool {
	_, ok := rt.(quotaReader)
	return ok
}

// ReadQuota queries an enabled runtime in an empty directory. It never calls
// Runtime.Run or reads credentials. Unsupported adapters stay explicit.
func ReadQuota(ctx context.Context, rt Runtime) Quota {
	reader, ok := rt.(quotaReader)
	if !ok {
		return Quota{Runtime: rt.Name(), Status: "unsupported"}
	}
	fail := Quota{Runtime: rt.Name(), Status: "failed"}
	dir, err := os.MkdirTemp("", "moki-usage-")
	if err != nil {
		return fail
	}
	defer os.RemoveAll(dir)
	ctx, cancel := context.WithTimeout(ctx, 12*time.Second)
	defer cancel()
	q, err := reader.readQuota(ctx, dir)
	if ctx.Err() != nil {
		fail.Status = "timeout"
		return fail
	}
	if err != nil {
		return fail
	}
	q.Runtime = rt.Name()
	return q.Checked(time.Now())
}

func (c *Codex) readQuota(ctx context.Context, dir string) (Quota, error) {
	var limits codexLimits
	err := c.WithCodexMetadata(ctx, dir, func(call func(string, any, any) error) error {
		return call("account/rateLimits/read", map[string]bool{"excludeResetCreditDetails": true}, &limits)
	})
	return limits.quota(), err
}

func (c *ClaudeCode) readQuota(ctx context.Context, dir string) (Quota, error) {
	// Never fall back to passing "/usage" as a prompt. A CLI that doesn't
	// recognize a command can turn it into a billable model request.
	cmd := toolcmd.CommandContext(ctx, c.path(), "-p", "--input-format", "stream-json",
		"--output-format", "stream-json", "--verbose", "--tools", "", "--strict-mcp-config",
		"--setting-sources", "user", "--settings", `{"disableAllHooks":true}`, "--no-session-persistence")
	cmd.Dir = dir
	var limits claudeLimits
	var init struct {
		Account struct{ SubscriptionType string }
	}
	err := withMetadataPipe(ctx, cmd, func(enc *json.Encoder, scanner *bufio.Scanner) error {
		call := func(id string, req, into any) error {
			if err := enc.Encode(map[string]any{"type": "control_request", "request_id": id, "request": req}); err != nil {
				return err
			}
			for scanner.Scan() {
				var msg struct {
					Type     string
					Response struct {
						ID       string `json:"request_id"`
						Subtype  string
						Response json.RawMessage
					}
				}
				if json.Unmarshal(scanner.Bytes(), &msg) != nil || msg.Type != "control_response" || msg.Response.ID != id {
					continue
				}
				if msg.Response.Subtype != "success" {
					return errors.New("Claude Code 未提供所请求的信息")
				}
				return json.Unmarshal(msg.Response.Response, into)
			}
			return errors.New("Claude Code 未返回结果")
		}
		if err := call("1", map[string]any{"subtype": "initialize"}, &init); err != nil {
			return err
		}
		return call("2", map[string]any{"subtype": "get_usage", "skip_behaviors": true}, &limits)
	})
	if limits.Plan == "" {
		limits.Plan = init.Account.SubscriptionType
	}
	return limits.quota(), err
}

func (a *Agy) readQuota(ctx context.Context, dir string) (Quota, error) {
	run := func(args ...string) ([]byte, error) {
		cmd := toolcmd.CommandContext(ctx, a.path(), args...)
		cmd.Dir = dir
		cmd.WaitDelay = 250 * time.Millisecond
		if a.ConfigDir != "" {
			cmd.Env = append(os.Environ(), "ANTIGRAVITY_CLI_CONFIG_DIR="+a.ConfigDir)
		}
		var out bytes.Buffer
		cmd.Stdout = &limitedWriter{w: &out, n: 1 << 20}
		if len(args) == 1 {
			cmd.Stderr = cmd.Stdout
		}
		err := cmd.Run()
		return out.Bytes(), err
	}
	// Older versions do not have a usage subcommand.
	help, err := run("--help")
	if err != nil {
		return Quota{}, err
	}
	found := false
	for line := range bytes.Lines(help) {
		if fields := bytes.Fields(line); len(fields) > 1 && string(fields[0]) == "usage" {
			found = true
			break
		}
	}
	if !found {
		return Quota{Status: "unsupported"}, nil
	}
	raw, err := run("usage", "--json")
	if err != nil {
		return Quota{}, err
	}
	var limits agyLimits
	if err = json.Unmarshal(raw, &limits); err != nil {
		return Quota{}, err
	}
	return limits.quota(), nil
}
