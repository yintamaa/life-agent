// Package localpath converts local filesystem paths to and from file URIs.
package localpath

import (
	"net/url"
	"path/filepath"
	"runtime"
	"strings"
)

// URI keeps the drive letter in the path. In particular, C: must never
// become a URI authority or an unescaped # become a fragment in SQLite.
func URI(path, query string) string {
	name := filepath.ToSlash(path)
	if runtime.GOOS == "windows" && filepath.IsAbs(path) && !strings.HasPrefix(name, "/") {
		name = "/" + name
	}
	u := url.URL{Scheme: "file", Path: name, OmitHost: !strings.HasPrefix(name, "/"), RawQuery: query}
	return u.String()
}

// FromURI accepts only an absolute local file path, not a remote authority.
func FromURI(raw string) string {
	u, err := url.Parse(raw)
	if err != nil || u.Scheme != "file" || u.Host != "" || u.User != nil || u.Opaque != "" || u.RawQuery != "" || u.Fragment != "" {
		return ""
	}
	path := u.Path
	if runtime.GOOS == "windows" {
		if !strings.HasPrefix(path, "/") || strings.HasPrefix(path, "//") {
			return ""
		}
		path = path[1:]
		if strings.Contains(path, `\`) {
			return ""
		}
	}
	path = filepath.FromSlash(path)
	if !filepath.IsAbs(path) {
		return ""
	}
	return filepath.Clean(path)
}
