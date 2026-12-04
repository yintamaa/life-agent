package work

import (
	"path/filepath"
	"regexp"
	"strings"
	"unicode/utf8"
)

// activityMax caps the activity line (runes).
const activityMax = 40

// Activity turns one tool call into what the agent is doing, in a few words:
// "改 work.go", "跑测试", "搜索 TODO". Shown on agent rows and cards while the
// call is the agent's latest step; the hub clears it once the agent writes
// text or the turn ends.
func Activity(tool, input string) string {
	in := strings.TrimSpace(input)
	base := func(p string) string {
		p = strings.TrimSpace(p)
		if p == "" {
			return ""
		}
		return filepath.Base(p)
	}
	var s string
	switch tool {
	case "Read", "NotebookRead":
		s = "读 " + base(in)
	case "Edit", "MultiEdit", "NotebookEdit":
		s = "改 " + base(in)
	case "Write":
		s = "写 " + base(in)
	case "edit": // codex: JSON list of changes
		if m := codexPath.FindStringSubmatch(in); m != nil {
			s = "改 " + base(m[1])
		} else {
			s = "改文件"
		}
	case "Grep", "Glob", "LS":
		s = "搜索 " + firstLine(in)
	case "WebSearch", "web_search":
		s = "查资料 " + firstLine(in)
	case "WebFetch":
		s = "看网页 " + host(in)
	case "TodoWrite":
		s = "更新计划"
	case "Task", "Agent":
		s = "派子任务 " + firstLine(in)
	case "Bash", "shell":
		s = shellActivity(in)
	default:
		if tool == "" {
			return ""
		}
		s = "调用 " + tool
	}
	return clipRunes(strings.TrimSpace(s), activityMax)
}

var codexPath = regexp.MustCompile(`"path"\s*:\s*"([^"]+)"`)

// shellActivity names common commands by intent; anything else shows the
// command itself.
func shellActivity(cmd string) string {
	c := firstLine(cmd)
	// codex wraps commands as: bash -lc '<cmd>'
	for _, pre := range []string{"bash -lc ", "/bin/bash -lc ", "sh -c ", "zsh -lc "} {
		if strings.HasPrefix(c, pre) {
			c = strings.Trim(strings.TrimPrefix(c, pre), `'"`)
		}
	}
	if i := strings.Index(c, "&&"); i > 0 && strings.HasPrefix(strings.TrimSpace(c[:i]), "cd ") {
		c = strings.TrimSpace(c[i+2:])
	}
	switch {
	case containsAny(c, "go test", "npm test", "pnpm test", "yarn test", "pytest", "cargo test", "vitest", "jest"):
		return "跑测试"
	case containsAny(c, "go build", "npm run build", "pnpm build", "vite build", "cargo build", "tsc", "make"):
		return "构建"
	case strings.HasPrefix(c, "git commit"):
		return "提交代码"
	case strings.HasPrefix(c, "git push"):
		return "推送代码"
	case strings.HasPrefix(c, "git diff"), strings.HasPrefix(c, "git status"), strings.HasPrefix(c, "git log"), strings.HasPrefix(c, "git show"):
		return "看改动"
	case strings.HasPrefix(c, "rg "), strings.HasPrefix(c, "grep "), strings.HasPrefix(c, "find "):
		return "搜索代码"
	case strings.HasPrefix(c, "cat "), strings.HasPrefix(c, "head "), strings.HasPrefix(c, "tail "), strings.HasPrefix(c, "sed -n "), strings.HasPrefix(c, "nl "):
		if f := strings.Fields(c); len(f) > 1 && !strings.HasPrefix(f[len(f)-1], "-") {
			return "读 " + filepath.Base(strings.Trim(f[len(f)-1], `'"`))
		}
	case c == "":
		return "跑命令"
	}
	return "跑 " + c
}

func containsAny(s string, subs ...string) bool {
	for _, x := range subs {
		if strings.Contains(s, x) {
			return true
		}
	}
	return false
}

func firstLine(s string) string {
	s = strings.TrimSpace(s)
	if i := strings.IndexByte(s, '\n'); i >= 0 {
		s = s[:i]
	}
	return strings.TrimSpace(s)
}

func host(u string) string {
	u = strings.TrimPrefix(strings.TrimPrefix(firstLine(u), "https://"), "http://")
	if i := strings.IndexByte(u, '/'); i > 0 {
		u = u[:i]
	}
	return u
}

func clipRunes(s string, n int) string {
	if utf8.RuneCountInString(s) <= n {
		return s
	}
	r := []rune(s)
	return string(r[:n-1]) + "…"
}
