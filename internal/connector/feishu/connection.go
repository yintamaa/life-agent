package feishu

import (
	"context"
	"encoding/json"
	"errors"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"time"
)

// The CLI owns tokens. The device code is passed only to the CLI polling
// process, never to a browser, SQLite, API errors or log messages.
const readScopes = "im:chat:read im:message:readonly im:message.p2p_msg:get_as_user im:message.group_msg:get_as_user im:chat.members:read contact:user.base:readonly"

type Account struct {
	Name string `json:"name"`
	ID   string `json:"-"`
}
type LoginPrompt struct {
	URL string `json:"url"`
	PNG []byte `json:"png"`
}
type deviceFlow struct {
	mu         sync.Mutex
	cancel     context.CancelFunc
	state      string
	generation int
}

func (c *Connector) Account() *Account { return c.account.Load() }
func (c *Connector) LoginState() string {
	c.login.mu.Lock()
	defer c.login.mu.Unlock()
	return c.login.state
}
func (c *Connector) CancelLogin() {
	f := &c.login
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.cancel != nil {
		f.cancel()
		f.cancel = nil
	}
	f.generation++
	f.state = ""
}

func (c *Connector) BeginLogin(ctx context.Context) (LoginPrompt, error) {
	f := &c.login
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.cancel != nil {
		return LoginPrompt{}, errors.New("已有授权正在进行，请先取消或等待完成")
	}
	fail := errors.New("无法启动飞书扫码授权，请检查 lark-cli 应用配置和网络")
	ctx, cancel := context.WithTimeout(ctx, 20*time.Second)
	defer cancel()
	data, err := exec.CommandContext(ctx, c.cfg.CLIPath, "auth", "login", "--scope", readScopes, "--no-wait", "--json").Output()
	if err != nil {
		return LoginPrompt{}, fail
	}
	var reply struct {
		URL      string `json:"verification_url"`
		Complete string `json:"verification_uri_complete"`
		Code     string `json:"device_code"`
	}
	if json.Unmarshal(data, &reply) != nil || reply.Code == "" {
		return LoginPrompt{}, fail
	}
	if reply.URL == "" {
		reply.URL = reply.Complete
	}
	u, err := url.Parse(reply.URL)
	if err != nil || u.Scheme != "https" || u.User != nil || !(strings.HasSuffix(u.Hostname(), ".feishu.cn") || strings.HasSuffix(u.Hostname(), ".larksuite.com")) {
		return LoginPrompt{}, fail
	}
	dir, err := os.MkdirTemp("", "lifeagent-qr-")
	if err != nil {
		return LoginPrompt{}, fail
	}
	defer os.RemoveAll(dir)
	cmd := exec.CommandContext(ctx, c.cfg.CLIPath, "auth", "qrcode", reply.URL, "--output", "login.png")
	cmd.Dir = dir
	if cmd.Run() != nil {
		return LoginPrompt{}, fail
	}
	png, err := os.ReadFile(filepath.Join(dir, "login.png"))
	if err != nil || len(png) < 8 || string(png[:8]) != "\x89PNG\r\n\x1a\n" {
		return LoginPrompt{}, fail
	}
	poll, stop := context.WithTimeout(context.Background(), 5*time.Minute)
	f.generation++
	gen := f.generation
	f.cancel = stop
	f.state = "pending"
	go func() {
		defer stop()
		err := exec.CommandContext(poll, c.cfg.CLIPath, "auth", "login", "--device-code", reply.Code, "--json").Run()
		f.mu.Lock()
		defer f.mu.Unlock()
		if gen != f.generation {
			return
		}
		f.cancel = nil
		if err != nil {
			f.state = "failed"
		} else {
			f.state = "authorized"
		}
	}()
	return LoginPrompt{URL: reply.URL, PNG: png}, nil
}
