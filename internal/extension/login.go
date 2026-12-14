package extension

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"net/url"
	"slices"
	"sync"
	"time"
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
	URL      string `json:"url"`
	Code     string `json:"user_code,omitempty"`
	Done     bool   `json:"done"`
	Interval int    `json:"interval"`
}
type loginFlow struct {
	mu      sync.Mutex
	step    string
	next    time.Time
	expires time.Time
	proc    *process
}

func (a *Archive) LoginAvailable() bool { return a.pkg.session != nil && a.process.Load() != nil }
func (a *Archive) SignedIn() bool       { return a.live.Load() != nil }
func (a *Archive) Account() string {
	if status := a.status.Load(); status != nil && status.State == "ok" {
		return status.Account
	}
	return ""
}

// Only approved HTTPS device authorization. No arbitrary redirect, secret
// form, raw channel call or browser-supplied step is accepted.
func (a *Archive) Login(ctx context.Context, action string) (DevicePrompt, error) {
	f := &a.login
	f.mu.Lock()
	defer f.mu.Unlock()
	s := a.process.Load()
	var empty DevicePrompt
	if s == nil || a.pkg.session == nil {
		return empty, errors.New("此插件没有可用的设备授权")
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
		if f.proc != s || f.step == "" || time.Now().After(f.expires) {
			return empty, errors.New("本次授权已结束，请重新开始")
		}
		if time.Now().Before(f.next) {
			return empty, errors.New("请按授权页提示等待")
		}
		step = f.step
	} else if action == "login" {
		f.proc = nil
		f.expires = time.Now().Add(5 * time.Minute)
	} else {
		return empty, errors.New("不支持的授权操作")
	}
	var answer struct {
		DevicePrompt
		Step string `json:"step"`
		Kind string `json:"kind"`
	}
	if err := s.invoke(ctx, "connector.login.step", map[string]string{"contribution": s.contribution, "step": step}, &answer); err != nil {
		return empty, err
	}
	if answer.Done {
		f.proc = nil
		s.wake()
		return DevicePrompt{Done: true}, nil
	}
	u, err := url.Parse(answer.URL)
	if err != nil || u.Scheme != "https" || u.User != nil || !slices.Contains(a.pkg.hosts, u.Host) || answer.Kind != "device_code" || answer.Step == "" {
		return empty, errors.New("插件未提供已批准的 HTTPS 设备授权页")
	}
	answer.Interval = max(2, answer.Interval)
	if answer.Interval > 300 {
		return empty, errors.New("授权已过期")
	}
	f.proc = s
	f.next = time.Now().Add(time.Duration(answer.Interval) * time.Second)
	f.step = answer.Step
	return answer.DevicePrompt, nil
}

func (s *process) wake() {
	select {
	case s.changed <- struct{}{}:
	default:
	}
}
