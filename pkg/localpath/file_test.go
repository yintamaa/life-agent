package localpath

import (
	"net/url"
	"path/filepath"
	"strings"
	"testing"
)

func TestLocalFileURI(t *testing.T) {
	path := filepath.Join(t.TempDir(), "小刺 #1 % ?", "example.db")
	raw := URI(path, "")
	if FromURI(raw) != path || strings.ContainsAny(raw, "#? ") {
		t.Fatal(raw, FromURI(raw))
	}
	u, err := url.Parse(URI(path, "mode=ro"))
	if err != nil || u.Host != "" || u.Query().Get("mode") != "ro" {
		t.Fatal(u, err)
	}
	for _, raw := range []string{"file://server/share", "https://server/file", "file:relative", "file:///dir#name"} {
		if FromURI(raw) != "" {
			t.Error(raw)
		}
	}
	if got := URI(filepath.Join("data", "example.db"), "mode=ro"); got != "file:data/example.db?mode=ro" {
		t.Fatal(got)
	}
}
