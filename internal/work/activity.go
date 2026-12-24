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
	case "cua_repl.js":
		s = firstLine(in)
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
	case "Bash", "PowerShell", "shell":
		s = shellActivity(in)
	case "exec": // codex: a script that runs commands
		s = "跑命令"
	default:
		if tool == "" {
			return ""
		}
		s = "调用 " + tool
	}
	return clipRunes(strings.TrimSpace(s), activityMax)
}

var codexPath = regexp.MustCompile(`"path"\s*:\s*"([^"]+)"`)

// shellActivity names a simple command by intent ("跑测试", "提交代码").
// Only a single command is named: anything chained (;, &&, |, a subshell)
// shows the command itself, so a summary never hides part of what runs.
func shellActivity(cmd string) string {
	c := unwrapShell(cmd)
	if c == "" {
		return "跑命令"
	}
	if strings.ContainsAny(c, ";|`$<>&") {
		return "跑 " + c
	}
	f := strings.Fields(c)
	head := f[0]
	sub := ""
	if len(f) > 1 {
		sub = f[1]
	}
	switch {
	case head == "git":
		switch sub {
		case "commit":
			return "提交代码"
		case "push":
			return "推送代码"
		case "diff", "status", "log", "show":
			return "看改动"
		}
	case (head == "go" || head == "cargo") && sub == "test", head == "pytest", head == "vitest", head == "jest",
		(head == "npm" || head == "pnpm" || head == "yarn") && sub == "test":
		return "跑测试"
	case (head == "go" || head == "cargo") && sub == "build", head == "tsc", head == "make",
		(head == "npm" || head == "pnpm") && (sub == "build" || sub == "run" && len(f) > 2 && f[2] == "build"),
		head == "npx" && (sub == "tsc" || sub == "vite" && len(f) > 2 && f[2] == "build"):
		return "构建"
	case head == "rg", head == "grep", head == "find":
		return "搜索代码"
	case head == "cat", head == "head", head == "tail", head == "nl", head == "sed" && sub == "-n":
		if last := f[len(f)-1]; len(f) > 1 && !strings.HasPrefix(last, "-") {
			return "读 " + filepath.Base(strings.Trim(last, `'"`))
		}
	}
	return "跑 " + c
}

// unwrapShell drops a codex-style "bash -lc '<cmd>'" wrapper and a leading
// "cd <dir> &&", keeping the first line.
func unwrapShell(cmd string) string {
	c := firstLine(cmd)
	for _, pre := range []string{"bash -lc ", "/bin/bash -lc ", "sh -c ", "zsh -lc "} {
		if strings.HasPrefix(c, pre) {
			c = strings.Trim(strings.TrimPrefix(c, pre), `'"`)
		}
	}
	if i := strings.Index(c, "&&"); i > 0 && strings.HasPrefix(strings.TrimSpace(c[:i]), "cd ") && !strings.ContainsAny(c[:i], ";|") {
		c = strings.TrimSpace(c[i+2:])
	}
	return strings.TrimSpace(c)
}

// ApprovalActivity is the activity line while a call waits for approval:
// commands are shown as written (no intent summary next to an approval).
func ApprovalActivity(tool, input string) string {
	if tool == "Bash" || tool == "shell" {
		return clipRunes("等你批准：跑 "+unwrapShell(input), activityMax)
	}
	return clipRunes("等你批准："+Activity(tool, input), activityMax)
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
