package dialog

import (
	"errors"
	"regexp"
	"strings"
	"unicode/utf8"
)

const PageSize = 30

type Cursor struct {
	At  int64  `json:"at"`
	ID  string `json:"id"`
	Seq int64  `json:"seq"`
}

type Search struct {
	Query  string  `json:"query"`
	Before *Cursor `json:"before,omitempty"`
}

type Match struct {
	Cursor
	Type      string `json:"type"`
	Title     string `json:"title"`
	Node      string `json:"node"`
	Runtime   string `json:"runtime"`
	Workspace string `json:"workspace"`
	Role      string `json:"role,omitempty"`
	ParentID  string `json:"parent_id,omitempty"`
	Prefix    string `json:"prefix"`
	Text      string `json:"text"`
	Suffix    string `json:"suffix"`
}

type Page struct {
	Hits    []Match `json:"hits"`
	Next    *Cursor `json:"next,omitempty"`
	Skipped int     `json:"skipped,omitempty"`
}

type Matcher struct {
	pattern *regexp.Regexp
}

func (search Search) Compile() (Matcher, error) {
	query := strings.TrimSpace(search.Query)
	if query == "" || utf8.RuneCountInString(query) > 128 {
		return Matcher{}, errors.New("请输入 1 到 128 个字符")
	}
	if cursor := search.Before; cursor != nil && (cursor.ID == "" || cursor.Seq <= 0) {
		return Matcher{}, errors.New("查找位置失效，请重新搜索")
	}
	return Matcher{pattern: regexp.MustCompile("(?i)" + regexp.QuoteMeta(query))}, nil
}

func (matcher Matcher) Find(text string, hit *Match) bool {
	switch hit.Type {
	case "user", "text", "result", "error":
	default:
		return false
	}
	if hit.Role == "main" && hit.Type == "text" {
		return false
	}
	index := matcher.pattern.FindStringIndex(text)
	if index == nil {
		return false
	}
	start, end := index[0], index[1]
	for count := 0; start > 0 && count < 32; count++ {
		_, size := utf8.DecodeLastRuneInString(text[:start])
		start -= size
	}
	for count := 0; end < len(text) && count < 54; count++ {
		_, size := utf8.DecodeRuneInString(text[end:])
		end += size
	}
	hit.Prefix = text[start:index[0]]
	hit.Text = text[index[0]:index[1]]
	hit.Suffix = text[index[1]:end]
	if start > 0 {
		hit.Prefix = "…" + hit.Prefix
	}
	if end < len(text) {
		hit.Suffix += "…"
	}
	return true
}
