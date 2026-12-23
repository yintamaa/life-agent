package firststart

import (
	"bytes"
	"os"
	"strings"
	"testing"
)

func TestBackgroundLimit(t *testing.T) {
	for _, tool := range []string{"codex", "claude", "agy", "t3", "traecli"} {
		model := ""
		if tool == "t3" {
			model = "chosen"
		}
		initial, err := ConfigWithModel(tool, "/repo", "/bin/tool", model)
		if err != nil {
			t.Fatal(err)
		}
		_, profile, err := ProfileWithModel(tool, "/repo", "/bin/tool", model)
		if err != nil {
			t.Fatal(err)
		}
		for _, generated := range [][]byte{initial, profile} {
			if !bytes.Contains(generated, []byte("\n  max_concurrent: 20\n")) {
				t.Fatalf("%s missing default limit", tool)
			}
			if bytes.Count(generated, []byte(defaultOutside)) != 1 {
				t.Fatalf("missing external session settings for %s", tool)
			}
		}
		old := bytes.Replace(profile, []byte("max_concurrent: 20\n"), []byte("max_concurrent: 2\n"), 1)
		if !MatchesProfile(old, profile) || MatchesProfile(append(bytes.Clone(old), '#'), profile) {
			t.Fatalf("%s must accept only the exact previous profile", tool)
		}
		prefix, _, _ := bytes.Cut(old, []byte("agents:\n"))
		if PreviousProfile(tool, prefix, profile) != (tool == "t3" || tool == "traecli") {
			t.Fatalf("unexpected task-only profile recognition for %s", tool)
		}
	}
}

func TestPreservePreviousDiscoveryChoice(t *testing.T) {
	for _, tool := range Tools() {
		model := ""
		if tool.Command == "t3" {
			model = "chosen"
		}
		_, fresh, err := ProfileWithModel(tool.Command, "/repo", "/bin/tool", model)
		if err != nil {
			t.Fatal(err)
		}
		for _, legacy := range []struct{ header, scope string }{
			{"# 本机首次启动。消息、外部会话扫描和控制默认关闭。\n", "  outside: {disabled: true, control: false}\n"},
			{"# 本机首次启动。只读显示活跃的原窗口，消息渠道默认关闭。\n", "  outside: {disabled: false, live_only: true, control: false, local_only: true}\n"},
		} {
			old := bytes.Replace(fresh, []byte(localHeader), []byte(legacy.header), 1)
			old = bytes.Replace(old, []byte(defaultOutside), []byte(legacy.scope), 1)
			for _, previous := range [][]byte{old, bytes.Replace(old, []byte(defaultLimit), []byte("  max_concurrent: 2\n"), 1)} {
				if !MatchesProfile(previous, fresh) || MatchesProfile(bytes.Replace(previous, []byte("control: false"), []byte("control: true"), 1), fresh) {
					t.Fatalf("unexpected legacy match for %s", tool.Command)
				}
				base, _, _ := bytes.Cut(previous, []byte("agents:\n"))
				updated, ok := UpgradeProfile(tool.Command, base, fresh)
				if ok != (tool.Command == "t3" || tool.Command == "traecli") || ok && !bytes.Equal(updated, old) {
					t.Fatalf("unexpected profile upgrade for %s", tool.Command)
				}
			}
		}
	}
}

func TestConfig(t *testing.T) {
	for _, name := range []string{"codex", "agy", "claude"} {
		b, err := Config(name, "/repo #1\nlisten: public", "/my bin/tool")
		if err != nil || strings.Count(string(b), "\nlisten:") != 1 || !strings.Contains(string(b), "control: true") {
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
		if err != nil || seen[dir] || again != dir || !strings.HasPrefix(dir, "data/local-") || !strings.Contains(string(b), "data_dir: "+dir+"\n") || !strings.Contains(string(b), defaultOutside) {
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

func TestSourceConfigNoToolsOrUnsafePaths(t *testing.T) {
	missing := func(Tool) (string, error) { return "", os.ErrNotExist }
	for _, root := range []string{"/", ".", "../repo", "/repo/..", "/unsafe\xff"} {
		if _, err := SourceConfig(root, missing); err == nil {
			t.Fatal(root)
		}
	}
	called := 0
	data, err := SourceConfig("/repo\nlisten: bad #", func(tool Tool) (string, error) {
		called++
		return missing(tool)
	})
	if err != nil || called != len(Tools()) || bytes.Count(data, []byte("\nlisten:")) != 1 ||
		!bytes.Contains(data, []byte("local_tools: {}")) || !bytes.Contains(data, []byte("worktree: true")) ||
		!bytes.Contains(data, []byte(defaultOutside)) {
		t.Fatalf("unsafe source configuration %s: %v", data, err)
	}
}
