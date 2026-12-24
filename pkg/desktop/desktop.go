// Package desktop exposes optional native desktop actions. The caller checks
// local user access before invoking the picker and authorizes paths separately.
package desktop

import (
	"context"
	"errors"
	"net"
	"net/url"
	"time"
)

// OpenWorkbench accepts only a loopback HTTP URL, never a file or scheme
// from an HTTP client.
func OpenWorkbench(ctx context.Context, page string) error {
	u, err := url.Parse(page)
	if err != nil || u.Scheme != "http" || u.User != nil || !net.ParseIP(u.Hostname()).IsLoopback() {
		return errors.New("请使用本机工作台地址")
	}
	return openURL(ctx, page)
}

// PickFolder returns an empty path on cancellation. A manual path remains
// available whenever the desktop picker cannot be used.
func PickFolder(ctx context.Context) (string, error) {
	ctx, cancel := context.WithTimeout(ctx, 2*time.Minute)
	defer cancel()
	path, err := pick(ctx)
	if err != nil {
		return "", errors.New("无法打开文件夹选择器，请手动填写路径")
	}
	return path, nil
}
