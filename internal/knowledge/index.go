package knowledge

import (
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"strings"
	"unicode/utf8"
)

func Hash(s string) string   { h := sha256.Sum256([]byte(s)); return hex.EncodeToString(h[:]) }
func Key(text string) string { return Hash(strings.Join(strings.Fields(text), " ")) }

type Part struct{ Title, Text, File, Topic string }

func shorten(s string, n int) string {
	if utf8.RuneCountInString(s) <= n {
		return s
	}
	return string([]rune(s)[:n])
}

func Topic(kind, title, body string) string {
	switch kind {
	case "偏好", "目标", "技能":
		return kind
	}
	rules := []struct{ name, words string }{
		{"故障排查", "告警|排查|故障|超时|重试|监控|日志|troubleshoot|incident|debug|alert"},
		{"测试与质量", "测试|用例|回归|验收|test|quality|review|评审"},
		{"安装与交付", "部署|配置|安装|发布|构建|升级|install|release|config|build|deploy|setup|changelog"},
		{"接口与数据", "接口|数据库|协议|api|sql|schema|数据结构|webhook"},
		{"架构与设计", "设计|架构|实现|模块|原理|代码目录|architecture|design|依赖|go.mod|package.json"},
		{"协作与流程", "规范|流程|任务|协作|agent|skill|工作流|偏好|contribut"},
		{"使用指南", "指南|快速|入门|使用|readme|guide|usage|tutorial"},
	}
	for _, s := range []string{strings.ToLower(title), strings.ToLower(shorten(body, 280))} {
		for _, r := range rules {
			for _, word := range strings.Split(r.words, "|") {
				if strings.Contains(s, word) {
					return r.name
				}
			}
		}
	}
	if kind == "经验" {
		return "经验"
	}
	return "综合资料"
}

// Split at headings or paragraph boundaries. Never send a whole repository
// into one model request. Identical material can keep several citations.
func Split(s Snapshot) ([]Part, error) {
	var out []Part
	for _, d := range s.Documents {
		root := strings.TrimSpace(d.Title)
		if root == "" || root == "/" {
			root = "文档"
		}
		title := root
		partNo := 0
		start := len(out)
		var buf strings.Builder
		flush := func() {
			body := strings.TrimSpace(buf.String())
			buf.Reset()
			if body == "" {
				return
			}
			partNo++
			name := shorten(title, 88)
			if partNo > 1 {
				name += fmt.Sprintf("（续 %d）", partNo)
			}
			out = append(out, Part{name, body, d.Path, Topic("", title, body)})
		}
		var headings [6]string
		inCode := false
		for _, line := range strings.Split(strings.ReplaceAll(d.Text, "\r\n", "\n"), "\n") {
			line = strings.TrimRight(line, " \t\r")
			if strings.HasPrefix(line, "```") || strings.HasPrefix(line, "~~~") {
				inCode = !inCode
			}
			if !inCode && strings.HasPrefix(line, "#") {
				n := len(line) - len(strings.TrimLeft(line, "#"))
				if n <= 6 && len(line) > n && line[n] == ' ' {
					flush()
					partNo = 0
					headings[n-1] = strings.TrimSpace(line[n:])
					clear(headings[n:])
					title = headings[n-1]
					for i := n - 2; i >= 0; i-- {
						if headings[i] != "" {
							title = headings[i] + " · " + title
							break
						}
					}
					if title == "" {
						title = root
					}
					if d.Path != "" {
						title = shorten(d.Path, 36) + " · " + title
					}
					continue
				}
			}
			if len(out) >= 6000 {
				return nil, errors.New("章节超过 6000 段，请拆分知识源")
			}
			if buf.Len()+len(line) > 4800 {
				flush()
			}
			for len(line) > 4800 {
				n := 4800
				for !utf8.RuneStart(line[n]) {
					n--
				}
				buf.WriteString(line[:n])
				flush()
				line = line[n:]
			}
			if line != "" || buf.Len() > 0 {
				buf.WriteString(line + "\n")
			}
		}
		flush()
		if len(out) == start && strings.TrimSpace(d.Text) != "" {
			buf.WriteString(shorten(d.Text, 1200))
			flush()
		}
	}
	if len(out) > 6000 {
		return nil, errors.New("章节超过 6000 段，请拆分知识源")
	}
	if len(out) == 0 {
		return nil, errors.New("未取得正文，保留上次同步内容")
	}
	return out, nil
}
