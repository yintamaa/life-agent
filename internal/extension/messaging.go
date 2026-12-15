package extension

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"time"
)

// The hub owns this private directory and never listens on TCP.
func cleanupMessaging(path string) {
	_ = os.Remove(path)
	_ = os.Remove(filepath.Dir(path))
}

func (s *process) messaging(ctx context.Context, method, path string, data []byte, out any) error {
	if s.socket == "" {
		return errors.New("插件未提供消息接口")
	}
	tr := &http.Transport{DisableKeepAlives: true, DialContext: func(ctx context.Context, _, _ string) (net.Conn, error) {
		return (&net.Dialer{}).DialContext(ctx, "unix", s.socket)
	}}
	req, err := http.NewRequestWithContext(ctx, method, "http://local/api/v1/messaging/larkx/"+path, bytes.NewReader(data))
	if err != nil {
		return err
	}
	req.Header.Set("X-Persona-Device", "life-agent-local")
	req.Header.Set("X-Persona-Role", "full")
	// RoundTrip does not follow redirects or retry an ambiguous POST.
	res, err := tr.RoundTrip(req)
	if err != nil {
		return err
	}
	defer res.Body.Close()
	if res.StatusCode != 200 {
		return fmt.Errorf("messaging status %d", res.StatusCode)
	}
	return json.NewDecoder(io.LimitReader(res.Body, 128<<10)).Decode(out)
}

func (a *Archive) CanAttach() bool {
	s := a.live.Load()
	return s != nil && s.socket != "" && a.ID() == LarkxSource && a.ManualSend() && slices.Contains(a.pkg.messaging, "attachments")
}

func (a *Archive) EmojiKeys(ctx context.Context) []string {
	s := a.live.Load()
	if s == nil || s.socket == "" || a.ID() != LarkxSource || !slices.Contains(a.pkg.messaging, "reactions") {
		return nil
	}
	ctx, cancel := context.WithTimeout(ctx, 2*time.Second)
	defer cancel()
	var page struct {
		Groups []struct {
			Keys []string `json:"keys"`
		} `json:"groups"`
	}
	if s.messaging(ctx, "GET", "emojis", nil, &page) != nil {
		return nil
	}
	var keys []string
	for _, g := range page.Groups {
		for _, key := range g.Keys {
			if emotionKey.MatchString(key) && !slices.Contains(keys, key) {
				keys = append(keys, key)
			}
			if len(keys) >= 256 {
				return keys
			}
		}
	}
	return keys
}

func (a *Archive) SendAttachment(ctx context.Context, chat, kind, name, op, fingerprint string, data []byte) error {
	if !a.CanAttach() || !validThreadPart(chat) || strings.Contains(chat, "/") || chat == "." || chat == ".." || op == "" || fingerprint == "" {
		return errors.New("当前会话不支持发送附件")
	}
	a.login.mu.Lock()
	defer a.login.mu.Unlock()
	s := a.live.Load()
	current, err := a.PrepareManual(ctx, chat)
	if s == nil || err != nil || current != fingerprint || a.live.Load() != s {
		return errors.New("账号或会话已变化，请重新检查")
	}
	digest := sha256.Sum256([]byte(fingerprint + "\x00" + op))
	id := fmt.Sprintf("%x-%x-%x-%x-%x", digest[:4], digest[4:6], digest[6:8], digest[8:10], digest[10:16])
	query := url.Values{"kind": {kind}, "name": {name}, "client_id": {id}}
	path := "conversations/" + url.PathEscape(chat) + "/attachments?" + query.Encode()
	var receipt struct {
		MessageID string `json:"message_id"`
	}
	if s.messaging(ctx, "POST", path, data, &receipt) != nil || receipt.MessageID == "" {
		return errors.New("未收到附件发送回执，请先在飞书核对")
	}
	return nil
}
