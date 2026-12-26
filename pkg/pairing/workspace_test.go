package pairing

import (
	"strings"
	"testing"
)

func TestWorkspaceLabel(t *testing.T) {
	for host, want := range map[string]string{
		"exampledeMac-mini.local": "Mac mini",
		"My-MacBook-Pro.local.":   "MacBook Pro",
		"小明的MacBook Air":          "MacBook Air",
		"mac-studio-2.LOCAL":      "Mac Studio 2",
		"iMacPro":                 "iMac Pro",
		"laptop":                  "laptop",
		"studio.local":            "studio",
		"studio.local.net":        "studio.local.net",
		"mini.local":              "mini",
		"mac-mini-files.local":    "mac-mini-files",
		"localhost":               "localhost",
		"invalid\u202e.local":     "",
		strings.Repeat("Z", 65):   "",
	} {
		if got := WorkspaceLabel(host); got != want {
			t.Errorf("%q: got %q, want %q", host, got, want)
		}
	}
}
