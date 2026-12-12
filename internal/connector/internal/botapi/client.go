// Package botapi shares the transport for JSON chat APIs. Provider URLs can
// contain credentials, so never propagate raw transport errors or redirects.
package botapi

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strconv"
	"strings"
	"time"
)

var ErrThreadNotFound = errors.New("thread_not_found")

var client = http.Client{
	Timeout:       45 * time.Second,
	CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
}

// RateLimit contains only a bounded delay. Provider responses can contain
// credentials, so neither headers nor response bodies are included in errors.
type RateLimit struct{ Delay time.Duration }

func (r *RateLimit) Error() string {
	return fmt.Sprintf("接口限流，至少等待 %s 后再试", r.Delay)
}
func (r *RateLimit) RetryAfter() time.Duration { return r.Delay }
func throttled(resp *http.Response) error {
	raw := strings.TrimSpace(resp.Header.Get("Retry-After"))
	seconds, err := strconv.ParseInt(raw, 10, 64)
	if err != nil {
		if at, err := http.ParseTime(raw); err == nil {
			seconds = int64(time.Until(at)/time.Second) + 1
		}
	}
	if seconds <= 0 {
		var body struct {
			Parameters struct {
				Retry int64 `json:"retry_after"`
			}
		}
		if json.NewDecoder(io.LimitReader(resp.Body, 4096)).Decode(&body) == nil {
			seconds = body.Parameters.Retry
		}
	}
	if seconds <= 0 {
		seconds = 60
	}
	return &RateLimit{Delay: time.Duration(min(seconds, 86400)) * time.Second}
}

func Call(ctx context.Context, endpoint, bearer string, args, result any) error {
	var body io.Reader
	method := http.MethodGet
	if args != nil {
		data, err := json.Marshal(args)
		if err != nil {
			return err
		}
		body = bytes.NewReader(data)
		method = http.MethodPost
	}
	req, err := http.NewRequestWithContext(ctx, method, endpoint, body)
	if err != nil {
		return errors.New("无效的 API 地址")
	}
	if args != nil {
		req.Header.Set("Content-Type", "application/json; charset=utf-8")
	}
	if bearer != "" {
		req.Header.Set("Authorization", "Bearer "+bearer)
	}
	resp, err := client.Do(req)
	if err != nil {
		if ctx.Err() != nil {
			return ctx.Err()
		}
		return errors.New("请求失败，请检查网络和代理")
	}
	defer resp.Body.Close()
	if resp.StatusCode == http.StatusTooManyRequests {
		return throttled(resp)
	}
	if resp.StatusCode != 200 {
		return fmt.Errorf("API HTTP %d", resp.StatusCode)
	}
	data, err := io.ReadAll(io.LimitReader(resp.Body, 8<<20))
	var header struct {
		OK    bool
		Error string
	}
	if err != nil || json.Unmarshal(data, &header) != nil {
		return errors.New("无法读取 API 响应")
	}
	if !header.OK {
		switch header.Error {
		case "thread_not_found":
			return ErrThreadNotFound
		case "ratelimited":
			return &RateLimit{Delay: time.Minute}
		case "missing_scope", "not_in_channel", "invalid_auth", "channel_not_found", "token_revoked":
			return errors.New(header.Error)
		}
		return errors.New("API 请求被拒绝，请确认权限与参数")
	}
	if err := json.Unmarshal(data, result); err != nil {
		return errors.New("API 返回格式异常")
	}
	return nil
}
