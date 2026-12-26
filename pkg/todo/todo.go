// Package todo defines personal checklist writes independently of agent execution.
package todo

import (
	"errors"
	"strings"
	"time"
	"unicode/utf8"
)

type Change struct {
	ID           string `json:"id"`
	Revision     int64  `json:"revision"` // zero creates, positive replaces editable fields
	Title        string `json:"title"`
	Due          string `json:"due"` // local calendar date
	Done         bool   `json:"done"`
	Conversation string `json:"conversation,omitempty"`
	Source       string `json:"source,omitempty"`
}

type Item struct {
	Change
	Tasks   []Link   `json:"tasks"`
	Capture *Capture `json:"capture,omitempty"`
	Advice  string   `json:"advice,omitempty"`
}

type Capture struct {
	ID         string `json:"id"`
	Revision   int64  `json:"revision"`
	Reason     string `json:"reason"`
	State      string `json:"state"`
	Due        int64  `json:"due"`
	Urgent     bool   `json:"urgent"`
	Text       string `json:"text"`
	Manual     bool   `json:"manual,omitempty"`
	Acceptance string `json:"acceptance,omitempty"`
}

type Link struct {
	ID     string `json:"id"`
	Title  string `json:"title"`
	Status string `json:"status"`
	// A shared conversation needs the exact event, not its latest status.
	Request  int64 `json:"request,omitempty"`
	Reply    int64 `json:"reply,omitempty"`
	Revision int64 `json:"revision,omitempty"`
}

func (c Change) Normalize() (Change, error) {
	c.Title = strings.TrimSpace(c.Title)
	if c.ID == "" || len(c.ID) > 2048 || c.Revision < 0 || c.Title == "" || utf8.RuneCountInString(c.Title) > 500 || len(c.Source) > 2048 || len(c.Conversation) > 2048 {
		return Change{}, errors.New("请检查待办内容，标题限 500 字")
	}
	if c.Due != "" {
		if _, err := time.Parse(time.DateOnly, c.Due); err != nil {
			return Change{}, errors.New("截止日期无效")
		}
	}
	return c, nil
}
