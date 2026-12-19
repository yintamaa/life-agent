package firststart

import (
	"strings"
	"testing"
)

func TestConfig(t *testing.T) {
	for _, name := range []string{"codex", "agy", "claude"} {
		b, err := Config(name, "/repo #1\nlisten: public", "/my bin/tool")
		if err != nil || strings.Count(string(b), "\nlisten:") != 1 || !strings.Contains(string(b), "control: false") {
			t.Fatalf("invalid %q %v", b, err)
		}
	}
	for _, arg := range [][3]string{{"bad", "/repo", "/tool"}, {"codex", "/", "/tool"}, {"codex", "/repo", "tool"}} {
		if _, err := Config(arg[0], arg[1], arg[2]); err == nil {
			t.Fatal(arg)
		}
	}
}
