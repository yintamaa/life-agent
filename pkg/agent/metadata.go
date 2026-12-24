package agent

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"io"
	"os/exec"
	"time"

	"github.com/yintamaa/life-agent/pkg/toolcmd"
)

// withMetadataPipe does not send prompts. Closing stdin lets the CLI remove
// its registration. Cancellation must also unblock a read held by a child.
func withMetadataPipe(ctx context.Context, cmd *exec.Cmd, read func(*json.Encoder, *bufio.Scanner) error) error {
	in, err := cmd.StdinPipe()
	if err != nil {
		return err
	}
	defer in.Close()
	out, err := cmd.StdoutPipe()
	if err != nil {
		return err
	}
	defer out.Close()
	if err := cmd.Start(); err != nil {
		return err
	}
	stop := context.AfterFunc(ctx, func() { _ = out.Close() })
	defer stop()
	defer func() {
		_ = in.Close()
		kill := time.AfterFunc(2*time.Second, func() { _ = cmd.Process.Kill() })
		defer kill.Stop()
		_ = cmd.Wait()
	}()
	scanner := bufio.NewScanner(io.LimitReader(out, 16<<20))
	scanner.Buffer(nil, 8<<20)
	return read(json.NewEncoder(in), scanner)
}

// WithCodexMetadata opens a short-lived stdio server with no threads or turns.
// The caller must extract only display fields, never return raw metadata.
func (c *Codex) WithCodexMetadata(ctx context.Context, dir string, read func(call func(string, any, any) error) error) error {
	cmd := toolcmd.CommandContext(ctx, c.path(), "app-server")
	cmd.Dir = dir
	return withMetadataPipe(ctx, cmd, func(enc *json.Encoder, scanner *bufio.Scanner) error {
		id := 0
		call := func(method string, params, result any) error {
			id++
			if err := enc.Encode(map[string]any{"id": id, "method": method, "params": params}); err != nil {
				return err
			}
			for scanner.Scan() {
				var msg struct {
					ID     int
					Result json.RawMessage
				}
				if json.Unmarshal(scanner.Bytes(), &msg) != nil || msg.ID != id {
					continue
				}
				if len(msg.Result) == 0 || string(msg.Result) == "null" {
					return errors.New("Codex 未提供所请求的信息")
				}
				if result == nil {
					return nil
				}
				return json.Unmarshal(msg.Result, result)
			}
			return errors.New("Codex 未返回结果")
		}
		if err := call("initialize", map[string]any{"clientInfo": map[string]string{"name": "life_agent", "version": "1"}}, nil); err != nil {
			return err
		}
		if err := enc.Encode(map[string]any{"method": "initialized", "params": map[string]any{}}); err != nil {
			return err
		}
		return read(func(method string, params, result any) error {
			switch method {
			case "model/list", "config/read", "account/rateLimits/read":
				return call(method, params, result)
			}
			return errors.New("不支持的只读查询")
		})
	})
}
