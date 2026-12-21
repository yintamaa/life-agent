package channel

import "testing"

func TestCalendarPreview(t *testing.T) {
	for input, want := range map[string]string{
		`[日历] {"contents":{"elements":{"summary_content":{"property":{"content":"评审"}}}}}`: "[日程] 评审",
		`[日历] {"title":{"element_ids":`: "[日程] 请在飞书中查看详情",
		`[日程] 已取消`:                      "[日程] 已取消",
		`{"summary":"示例"}`:              `{"summary":"示例"}`,
	} {
		if got := CalendarPreview(input); got != want {
			t.Errorf("CalendarPreview(%q) = %q, want %q", input, got, want)
		}
	}
}
