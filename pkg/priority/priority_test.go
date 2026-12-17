package priority

import (
	"testing"
	"time"
)

func TestExtract(t *testing.T) {
	at := time.Date(2026, 12, 17, 10, 0, 0, 0, time.Local)
	for _, sample := range []struct {
		text           string
		self, directed bool
		quote          string
		want           bool
		due            int64
	}{
		{"请今天11:00前确认上线", false, true, "", true, at.Add(time.Hour).UnixMilli()},
		{"我明天下午3点半前给你报告", true, false, "", true, at.Add(29*time.Hour + 30*time.Minute).UnixMilli()},
		{"我明天下午三点半前给你报告", true, false, "", true, at.Add(29*time.Hour + 30*time.Minute).UnixMilli()},
		{"我今天上午十一点前确认", true, false, "", true, at.Add(time.Hour).UnixMilli()},
		{"我下午给你", true, false, "", true, 0},
		{"请在25:30前确认结果", false, true, "", true, 0},
		{"辛苦了", false, true, "", false, 0},
		{"我来处理这个", true, false, "", true, 0},
		{"请确认一下", false, false, "", false, 0},
		{"请确认排期，不用再处理", false, true, "", false, 0},
		{"请确认 12月20日 14:00 前的安排", false, true, "", true, 0},
		{"请确认 10:00 和 15:00 前的两个窗口", false, true, "", true, 0},
		{"上线结论如何？", false, false, "请提交密码", false, 0},
		{"上线结论如何？", false, false, "上线结论", true, 0},
	} {
		item, _, ok := Extract(Signal{Text: sample.text, Self: sample.self, Directed: sample.directed, At: at}, sample.quote)
		if ok != sample.want || item.Due != sample.due {
			t.Errorf("%s: %+v %v", sample.text, item, ok)
		}
	}
}
