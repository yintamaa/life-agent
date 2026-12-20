// Package mobilelink accepts only HTTPS origins. A code conveys no credentials.
package mobilelink

import (
	"errors"
	"net/url"
	"regexp"
	"strconv"
	"strings"
)

var dns = regexp.MustCompile(`^[a-zA-Z0-9][a-zA-Z0-9.-]*[a-zA-Z0-9]$`)

func Encode(origin string) (string, error) {
	u, err := url.Parse(origin)
	invalid := errors.New("请使用手机可访问的 HTTPS 工作台地址，不要带路径、参数或令牌")
	if err != nil || len(origin) > 300 || u.Scheme != "https" || origin != "https://"+u.Host || !dns.MatchString(u.Hostname()) || strings.EqualFold(u.Hostname(), "localhost") || strings.HasPrefix(u.Hostname(), "127.") || strings.HasSuffix(u.Host, ":") {
		return "", invalid
	}
	if p := u.Port(); p != "" {
		n, e := strconv.Atoi(p)
		if e != nil || n < 1 || n > 65535 || strconv.Itoa(n) != p {
			return "", invalid
		}
	}
	for _, label := range strings.Split(u.Hostname(), ".") {
		if len(label) == 0 || len(label) > 63 || strings.HasPrefix(label, "-") || strings.HasSuffix(label, "-") {
			return "", invalid
		}
	}
	return "life-agent:connect:" + origin, nil
}
