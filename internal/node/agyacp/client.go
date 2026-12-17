// Package agyacp runs Persona's native Antigravity ACP client for one session.
package agyacp

import (
	"bufio"
	"context"
	"embed"
	"encoding/json"
	"errors"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"sync"
)

//go:embed persona.mjs bridge.mjs LICENSE
var assets embed.FS

type Question struct {
	ID, Question string
	Multi        bool
	Options      []string
}
type Event struct {
	Title                     string
	Questions                 []Question
	Type, Turn, Request, Text string
	OK, Failed                bool
	PID                       int
}
type Command struct {
	Answers map[string]string `json:"answers,omitempty"`
	Action  string            `json:"action"`
	Turn    string            `json:"turn"`
	Request string            `json:"request,omitempty"`
	Text    string            `json:"text,omitempty"`
	Images  []string          `json:"images,omitempty"`
}

type Client struct {
	PID  int
	in   io.WriteCloser
	done chan struct{}
	stop sync.Once
	mu   sync.Mutex
	ack  chan Event
}

func Start(ctx context.Context, bin, dir, cwd, id string, event func(Event)) (*Client, error) {
	if bin == "" {
		bin = "agy"
	}
	bin, err := exec.LookPath(bin)
	if err != nil {
		return nil, errors.New("找不到 agy CLI")
	}
	bin, err = filepath.Abs(bin)
	if err != nil {
		return nil, err
	}
	dir, err = filepath.Abs(dir)
	if err != nil {
		return nil, err
	}
	node, err := exec.LookPath("node")
	if err != nil {
		return nil, errors.New("agy ACP 需要 Node.js 22.13 或更新版本")
	}
	tmp, err := os.MkdirTemp("", "life-agent-acp-")
	if err != nil {
		return nil, err
	}
	if err = os.CopyFS(tmp, assets); err != nil {
		os.RemoveAll(tmp)
		return nil, err
	}
	cmd := exec.Command(node, filepath.Join(tmp, "bridge.mjs"))
	cmd.Dir = tmp
	in, err := cmd.StdinPipe()
	if err != nil {
		os.RemoveAll(tmp)
		return nil, err
	}
	out, err := cmd.StdoutPipe()
	if err != nil {
		in.Close()
		os.RemoveAll(tmp)
		return nil, err
	}
	if err = cmd.Start(); err != nil {
		in.Close()
		out.Close()
		os.RemoveAll(tmp)
		return nil, err
	}
	c := &Client{in: in, done: make(chan struct{}), ack: make(chan Event, 1)}
	go func() {
		defer close(c.done)
		defer os.RemoveAll(tmp)
		sc := bufio.NewScanner(out)
		sc.Buffer(nil, 1<<20)
		for sc.Scan() {
			var e Event
			if json.Unmarshal(sc.Bytes(), &e) != nil {
				break
			}
			if e.Type == "ack" {
				select {
				case c.ack <- e:
				default:
					c.Close()
				}
			} else {
				event(e)
			}
		}
		c.Close()
		out.Close()
		cmd.Wait()
	}()
	if err = c.call(ctx, map[string]string{"action": "open", "bin": bin, "dir": dir, "cwd": cwd, "session": id}); err != nil {
		c.Close()
		return nil, errors.New("agy ACP 恢复失败，请检查 Node.js 22.13+、本机 agy 登录和原会话")
	}
	return c, nil
}

func (c *Client) Done() <-chan struct{} { return c.done }

func (c *Client) Close() {
	c.stop.Do(func() { c.in.Close() })
}

func (c *Client) Act(ctx context.Context, cmd Command) error {
	return c.call(ctx, cmd)
}

// Only one command awaits a write acknowledgement. A timeout invalidates the
// transport so a late ack cannot confirm the next command. Never replay input.
func (c *Client) call(ctx context.Context, v any) error {
	c.mu.Lock()
	defer c.mu.Unlock()
	if err := ctx.Err(); err != nil {
		return err
	}
	done := make(chan error, 1)
	go func() { done <- json.NewEncoder(c.in).Encode(v) }()
	for {
		select {
		case err := <-done:
			if err != nil {
				c.Close()
				return errors.New("agy ACP 写入失败")
			}
		case ack := <-c.ack:
			if ack.PID > 0 {
				c.PID = ack.PID
			}
			if !ack.OK {
				return errors.New("agy 未接受操作，请核对当前轮次和审批状态")
			}
			return nil
		case <-c.done:
			return errors.New("agy ACP 连接已断开")
		case <-ctx.Done():
			c.Close()
			return errors.New("agy ACP 超时，请核对历史，消息不会自动重发")
		}
	}
}
