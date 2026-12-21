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

func TestCalendarDates(t *testing.T) {
	at := time.Date(2026, 12, 31, 23, 35, 0, 0, time.FixedZone("local", 8*3600))
	for _, sample := range []struct{ text, day string }{
		{"请今天下班前提交报告", "2026-12-31"},
		{"请明天确认排期", "2027-01-01"},
		{"麻烦后天发给我最终版", "2027-01-02"},
		{"请确认今天的会议安排", ""},
		{"请确认明天或后天的计划", ""},
		{"请确认下周三的安排", ""},
	} {
		item, _, ok := Extract(Signal{Text: sample.text, At: at, Directed: true}, "")
		if !ok || item.Day != sample.day || item.Due != 0 {
			t.Errorf("%s: %+v", sample.text, item)
		}
	}
	item, _, _ := Extract(Signal{Text: "请明天确认排期，不急", At: at, Directed: true}, "")
	if item.Urgent || item.Rank(at) < 3 || item.Rank(at.Add(time.Hour)) != 2 || item.Rank(at.Add(25*time.Hour)) != 0 {
		t.Fatal(item)
	}
}

func TestCaptureRequiresAnAction(t *testing.T) {
	for _, sample := range []struct {
		text                    string
		self, directed, capture bool
	}{
		{"谢谢你帮忙整理周报", false, true, false},
		{"他刚才说：请确认方案", false, true, false},
		{"我今天已经提交报告了", true, false, false},
		{"请你喝咖啡", false, true, false},
		{"明天我来处理吗？", true, false, false},
		{"等你", false, true, false},
		{"帮我核对一下时间", false, true, true},
		{"TODO: 预订评审会议室", true, false, true},
		{"待办：确认版本窗口", false, false, false},
		{"我来跟进发布", true, false, true},
		{"Could you review the release notes by tomorrow?", false, true, true},
	} {
		signal := Signal{Text: sample.text, Self: sample.self, Directed: sample.directed, At: time.Now()}
		_, _, ok := Extract(signal, "")
		if (ok && signal.CanCapture("")) != sample.capture {
			t.Error(sample.text)
		}
	}
}

func TestResponsibilityAndAdvice(t *testing.T) {
	for _, sample := range []struct {
		text                    string
		self, directed, capture bool
		advice                  string
	}{
		{"明天我把回归结论整理给你", true, false, true, "prepare"},
		{"这个我这边晚点跟进", true, false, true, ""},
		{"我先拟定测试计划", true, false, true, "prepare"},
		{"明天把发布计划发你", true, false, true, ""},
		{"好的，晚点给你反馈", true, false, true, ""},
		{"我帮你看一下", false, true, false, ""},
		{"明天把发布计划发我", true, false, false, ""},
		{"这版方便周五前拍板吗？", false, true, true, "decide"},
		{"能不能帮看下回归结果", false, true, true, ""},
		{"辛苦你梳理下变更清单", false, true, true, "prepare"},
		{"麻烦你把方案整理好再审批", false, true, true, "decide"},
		{"Could you draft a summary by tomorrow?", false, true, true, "prepare"},
		{"I'll confirm the plan by tomorrow", true, false, true, ""},
		{"我今天看了一下，没有问题", true, false, false, ""},
		{"我来处理吗", true, false, false, ""},
		{"我先不处理，等他来", true, false, false, ""},
		{"我来处理", true, false, false, ""},
		{"我明天帮你看一下", false, true, false, ""},
		{"我会让他整理材料", true, false, false, ""},
		{"她让我帮忙整理周报", true, false, false, ""},
		{"请他帮忙整理周报", false, true, false, ""},
		{"小组里谁能帮忙整理发布材料？", false, true, false, ""},
		{"请问你知道谁负责审批吗", false, true, false, ""},
		{"@所有人 请今天提交申请", false, true, false, ""},
		{"我申请查看权限", false, true, false, ""},
		{"确认一下费用", false, false, false, ""},
		{"请你帮我看一下，不需要了", false, true, false, ""},
		{"收到，辛苦了", true, true, false, ""},
	} {
		signal := Signal{Text: sample.text, Self: sample.self, Directed: sample.directed, At: time.Now()}
		item, _, ok := Extract(signal, "")
		captured := ok && signal.CanCapture("")
		if captured != sample.capture || captured && item.Advice != sample.advice {
			t.Errorf("%q got %+v capture=%v", sample.text, item, captured)
		}
	}
	if Advice("审批预算", "prepare") != "decide" || Advice("出个初版", "prepare") != "prepare" || Advice("发给团队", "execute") != "" {
		t.Fatal("invalid advice precedence")
	}
}

func TestNaturalDeadline(t *testing.T) {
	at := time.Date(2026, 12, 31, 10, 15, 0, 0, time.FixedZone("local", 8*3600))
	for _, sample := range []struct{ text, day, clock string }{
		{"请周五下午三点半前完成复盘", "2027-01-01", "15:30"},
		{"请下周一前提交周报", "2027-01-04", ""},
		{"请星期天整理数据", "2027-01-03", ""},
		{"请1月2日 18:00前整理清单", "2027-01-02", "18:00"},
		{"请2027-01-12前给我结果", "2027-01-12", ""},
		{"请2027年1月3号前给我结论", "2027-01-03", ""},
		{"请今天整理周报", "2026-12-31", ""},
		{"请确认下周五的会议", "", ""},
		{"请确认周一或周五的排期", "", ""},
		{"请确认周五 15:00 前的排期", "", ""},
		{"请确认2027-02-29前的计划", "", ""},
		{"请确认昨天提交的申请", "", ""},
		{"请下下周五前确认上线方案", "", ""},
		{"请2月30日确认排期", "", ""},
		{"请明天14:80前确认排期", "", ""},
		{"请大后天整理材料", "", ""},
	} {
		item, _, ok := Extract(Signal{Text: sample.text, At: at, Directed: true}, "")
		clock := ""
		if item.Due != 0 {
			clock = time.UnixMilli(item.Due).In(at.Location()).Format("15:04")
		}
		if !ok || item.Day != sample.day || clock != sample.clock {
			t.Errorf("%s: %+v %v", sample.text, item, ok)
		}
	}
}
