package channel

import (
	"encoding/json"
	"strings"
)

func CalendarPreview(text string) string {
	raw, found := strings.CutPrefix(text, "[日历]")
	if !found {
		raw, found = strings.CutPrefix(text, "[日程]")
	}
	if !found {
		return text
	}
	raw = strings.TrimSpace(raw)
	if !strings.HasPrefix(raw, "{") {
		return text
	}
	var event struct {
		Summary  string
		Contents struct {
			Elements struct {
				Summary struct {
					Property struct{ Content string }
				} `json:"summary_content"`
			}
		}
	}
	if len(raw) <= 400000 && json.Unmarshal([]byte(raw), &event) == nil {
		for _, value := range []string{event.Summary, event.Contents.Elements.Summary.Property.Content} {
			title := strings.Join(strings.Fields(value), " ")
			if title != "" && !strings.HasPrefix(title, "{") && !strings.HasPrefix(title, "[{") {
				return "[日程] " + title
			}
		}
	}
	return "[日程] 请在飞书中查看详情"
}
