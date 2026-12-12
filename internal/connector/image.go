package connector

import (
	"context"
	"errors"
	"io"
	"net/http"
	"net/url"
	"slices"
)

const MaxImageBytes = 12 << 20

func ReadImage(r io.Reader) ([]byte, error) {
	b, err := io.ReadAll(io.LimitReader(r, MaxImageBytes+1))
	if len(b) > MaxImageBytes {
		return nil, errors.New("图片超过 12 MiB")
	}
	return b, err
}

// FetchCDN restricts signed attachment URLs to provider hosts. Do not follow
// redirects or forward the connector's credentials.
func FetchCDN(ctx context.Context, raw string, hosts ...string) ([]byte, error) {
	u, err := url.Parse(raw)
	if err != nil || u.Scheme != "https" || u.User != nil || !slices.Contains(hosts, u.Host) {
		return nil, errors.New("图片来源不可用")
	}
	req, err := http.NewRequestWithContext(ctx, "GET", raw, nil)
	if err != nil {
		return nil, err
	}
	client := http.Client{CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	resp, err := client.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != 200 {
		return nil, errors.New("图片下载失败")
	}
	return ReadImage(resp.Body)
}
