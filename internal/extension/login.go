package extension

import (
	"context"
	"crypto/rand"
	"encoding/base64"
	"encoding/json"
	"errors"
	"net/url"
	"slices"
	"sync"
	"time"

	"github.com/skip2/go-qrcode"
)

// Session data belongs only to one package/contribution. Keep it in memory
// across process restarts. An explicit logout or hub exit drops it.
type session struct {
	mu      sync.Mutex
	encoded string
}

func (s *session) request(method string, raw json.RawMessage) (any, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	switch method {
	case "connector.secrets.load":
		return map[string]string{"data": s.encoded}, nil
	case "connector.secrets.save":
		var data struct {
			Data string `json:"data"`
		}
		if len(raw) > 1<<20 || json.Unmarshal(raw, &data) != nil || data.Data == "" {
			return nil, errors.New("invalid session")
		}
		if _, err := base64.StdEncoding.DecodeString(data.Data); err != nil {
			return nil, errors.New("invalid session")
		}
		s.encoded = data.Data
	case "connector.secrets.delete":
		s.encoded = ""
	default:
		return nil, &Error{Message: "not granted", Code: "permission_denied"}
	}
	return struct{}{}, nil
}

type DevicePrompt struct {
	Issuer    string `json:"issuer,omitempty"`
	URL       string `json:"url,omitempty"`
	PNG       []byte `json:"png,omitempty"`
	Flow      string `json:"flow,omitempty"`
	ExpiresAt int64  `json:"expires_at,omitempty"`
	Code      string `json:"user_code,omitempty"`
	Done      bool   `json:"done"`
	Interval  int    `json:"interval"`
}
type loginFlow struct {
	mu      sync.Mutex
	id      string
	step    string
	next    time.Time
	expires time.Time
	proc    *process
}

func (a *Archive) LoginAvailable() bool { return a.pkg.session != nil && a.process.Load() != nil }
func (a *Archive) NeedsLogin() bool {
	status := a.status.Load()
	return status != nil && status.State == "not_signed_in"
}
func (a *Archive) SignedIn() bool { return a.live.Load() != nil }
func (a *Archive) Account() string {
	if status := a.status.Load(); status != nil && status.State == "ok" {
		return status.Account
	}
	return ""
}

// Only render an approved prompt. The plugin's step stays in the hub and
// the browser receives a separate handle scoped to this login attempt.
func (a *Archive) Login(ctx context.Context, action, flow string) (DevicePrompt, error) {
	f := &a.login
	f.mu.Lock()
	defer f.mu.Unlock()
	s := a.process.Load()
	var empty DevicePrompt
	if s == nil || a.pkg.session == nil {
		return empty, errors.New("此插件没有可用的设备授权")
	}
	if action == "cancel" {
		if f.proc == s && flow != "" && flow == f.id {
			f.proc, f.step, f.id = nil, "", ""
		}
		return DevicePrompt{Done: true}, nil
	}
	if action == "logout" {
		f.proc = nil
		a.live.Store(nil)
		s.writable.Store(nil)
		if err := s.invoke(ctx, "connector.logout", ConnectorParams{Contribution: s.contribution}, nil); err != nil {
			return empty, err
		}
		_, _ = a.pkg.session.request("connector.secrets.delete", nil)
		a.status.Store(nil)
		s.wake()
		return DevicePrompt{Done: true}, nil
	}
	if a.live.Load() != nil {
		return DevicePrompt{Done: true}, nil
	}
	step := ""
	if action == "poll" {
		if f.proc != s || flow == "" || flow != f.id || f.step == "" || time.Now().After(f.expires) {
			return empty, errors.New("本次授权已结束，请重新开始")
		}
		if time.Now().Before(f.next) {
			return empty, errors.New("请按授权页提示等待")
		}
		step = f.step
	} else if action == "login" {
		f.proc = nil
		f.id = rand.Text()
		f.expires = time.Now().Add(5 * time.Minute)
	} else {
		return empty, errors.New("不支持的授权操作")
	}
	var answer struct {
		URL      string `json:"url"`
		Code     string `json:"user_code"`
		Done     bool   `json:"done"`
		Interval int    `json:"interval"`
		Step     string `json:"step"`
		Kind     string `json:"kind"`
	}
	if err := s.invoke(ctx, "connector.login.step", map[string]string{"contribution": s.contribution, "step": step}, &answer); err != nil {
		return empty, err
	}
	if s != a.process.Load() {
		return empty, errors.New("连接已重启，请重新获取二维码")
	}
	if answer.Done {
		f.proc = nil
		s.wake()
		return DevicePrompt{Done: true}, nil
	}
	f.proc = nil
	answer.Interval = max(2, answer.Interval)
	if answer.Interval > 300 || time.Now().After(f.expires) {
		return empty, errors.New("授权已过期，请重新获取二维码")
	}
	if answer.Step == "" {
		return empty, errors.New("插件没有返回有效登录步骤")
	}
	prompt, err := a.pkg.loginPrompt(answer.Kind, answer.URL, answer.Code)
	if err != nil {
		return empty, err
	}
	prompt.Flow, prompt.ExpiresAt, prompt.Interval = f.id, f.expires.UnixMilli(), answer.Interval
	f.proc = s
	f.next = time.Now().Add(time.Duration(answer.Interval) * time.Second)
	f.step = answer.Step
	return prompt, nil
}

func (p *Package) loginPrompt(kind, content, code string) (DevicePrompt, error) {
	var prompt DevicePrompt
	if len(content) == 0 || len(content) > 2048 || len(code) > 128 {
		return prompt, errors.New("插件返回的登录信息无效")
	}
	var challenge map[string]json.RawMessage
	if kind == "qr" && p.structuredQR && json.Unmarshal([]byte(content), &challenge) == nil && len(challenge) != 0 {
		// App-specific QR data is never a navigable URL. It is available
		// only to explicitly trusted, read-only archive connectors.
		prompt.Issuer = p.Connector.Name
	} else {
		u, err := url.Parse(content)
		if err != nil || u.Scheme != "https" || u.Hostname() == "" || u.User != nil || !slices.Contains(p.hosts, u.Host) || (kind != "device_code" && kind != "qr") {
			return prompt, errors.New("插件未提供已批准的扫码授权页")
		}
		prompt.Issuer = u.Host
		if kind == "device_code" {
			prompt.URL, prompt.Code = content, code
		}
	}
	// Encode locally. Never forward the login challenge to an image service.
	png, err := qrcode.Encode(content, qrcode.Medium, 400)
	if err != nil {
		return DevicePrompt{}, errors.New("登录二维码生成失败")
	}
	prompt.PNG = png
	return prompt, nil
}

func (s *process) wake() {
	select {
	case s.changed <- struct{}{}:
	default:
	}
}
