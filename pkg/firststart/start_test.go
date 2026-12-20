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

func TestProfile(t *testing.T) {
	if CheckBlank(nil, nil) == nil || CheckBlank([]byte("a"), []byte("b")) == nil || CheckBlank([]byte("a"), []byte("a")) != nil {
		t.Fatal("template guard")
	}
	seen := map[string]bool{}
	for _, pair := range [][2]string{{"codex", "/repo"}, {"claude", "/repo"}, {"agy", "/repo"}, {"codex", "/other"}} {
		dir, b, err := Profile(pair[0], pair[1], "/bin/tool")
		again, _, _ := Profile(pair[0], pair[1], "/another/tool")
		if err != nil || seen[dir] || again != dir || !strings.HasPrefix(dir, "data/local-") || !strings.Contains(string(b), "data_dir: "+dir+"\n") || !strings.Contains(string(b), "disabled: true, control: false") {
			t.Fatalf("profile %s: %v", dir, err)
		}
		seen[dir] = true
	}
}

func TestNativeMainTools(t *testing.T) {
	if _, err := Config("t3", "/project", "/bin/t3"); err == nil {
		t.Fatal("missing model")
	}
	for _, tc := range []struct{ tool, model string }{{"t3", "model\nlisten: public"}, {"traecli", ""}} {
		data, err := ConfigWithModel(tc.tool, "/project", "/bin/tool", tc.model)
		if err != nil || !strings.Contains(string(data), "assistant: {agent: xiaoci}") || strings.Count(string(data), "\nlisten:") != 1 || !strings.Contains(string(data), tc.tool+": {enabled: true") {
			t.Fatal(err, string(data))
		}
	}
}
