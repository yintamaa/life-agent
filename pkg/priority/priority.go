package priority

import (
	"regexp"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"
)

type Signal struct {
	Text           string
	At             time.Time
	Self, Directed bool
}

type Suggestion struct {
	Line  int    `json:"line"`
	Quote string `json:"quote"`
}

type Item struct {
	Title  string `json:"title"`
	Reason string `json:"reason"`
	Due    int64  `json:"due"`
	Urgent bool   `json:"urgent"`
}

var (
	request   = regexp.MustCompile(`麻烦.+|请你|请帮|请.{0,12}(确认|提交|看|回复|处理|审批|评审|提供)|能否|可以帮|需要你|帮忙|辛苦.{0,8}(看|确认|处理|发)|等你|等着你|你来|确认一下|看一下|给我.{0,6}(结论|反馈)|(?i:can you|could you|please )`)
	cancelled = regexp.MustCompile(`^(?:取消|撤销|已取消)[：:]\s*(.+)$`)
	promise   = regexp.MustCompile(`我(会|来|负责|保证|稍后|一会|晚点|待会|尽快|马上|再|下班前|今天|明天|周[一二三四五六日]|下午|上午|晚上|中午|早上|[0-9]{1,2}[点:：]).{0,32}(给|发|做|看|查|跟|改|处理|回复|答复|确认|解决|补|提交|提供|反馈|评审|负责|整理|验证|交付|同步)|(?i:i will |i'll )`)
	blocked   = regexp.MustCompile(`等你|等着你|卡在|阻塞|阻塞中|紧急|尽快|马上|(?i:blocked|urgent|asap)`)
	negative  = regexp.MustCompile(`无需|不用|不需要|已取消|已解决|已完成|我已经|不必|别再|不用再|仅供参考`)
	clock     = regexp.MustCompile(`(今天|明天|后天)?\s*(上午|早上|中午|下午|晚上)?\s*([01]?[0-9]|2[0-3]|十[一二]?|[一二两三四五六七八九])([:：]([0-5][0-9])|点(半|[0-5]?[0-9]分)?)\s*(之前|以前|截止|前|为止)?`)
	otherDate = regexp.MustCompile(`昨天|昨日|周[一二三四五六日天]|星期|[0-9](月|日|号|/|-)[0-9]?|[上下]周|[0-9]{3,}[:：点]|(?:2[4-9]|[3-9][0-9])[:：点]|[:：][6-9][0-9]`)
)

func deadline(text string, at time.Time) (int64, string) {
	matches := clock.FindAllStringSubmatch(text, 2)
	if len(matches) != 1 || otherDate.MatchString(text) {
		return 0, ""
	}
	match := matches[0]
	if match[7] == "" && !strings.Contains(text, "截止") && !strings.Contains(text, "最晚") {
		return 0, ""
	}
	number := func(text string) int {
		if value, err := strconv.Atoi(text); err == nil {
			return value
		}
		return map[string]int{"一": 1, "两": 2, "二": 2, "三": 3, "四": 4, "五": 5, "六": 6,
			"七": 7, "八": 8, "九": 9, "十": 10, "十一": 11, "十二": 12}[text]
	}
	hour, minute := number(match[3]), number(match[5])
	if match[6] == "半" {
		minute = 30
	} else if match[6] != "" {
		minute = number(strings.TrimSuffix(match[6], "分"))
	}
	if match[2] == "下午" || match[2] == "晚上" || match[2] == "中午" {
		if hour < 12 {
			hour += 12
		}
	} else if match[2] == "" && hour > 0 && hour < 8 && strings.Contains(match[4], "点") {
		return 0, ""
	}
	days := map[string]int{"明天": 1, "后天": 2}[match[1]]
	due := time.Date(at.Year(), at.Month(), at.Day()+days, hour, minute, 0, 0, at.Location())
	return due.UnixMilli(), match[0]
}

func CancellationKey(signal Signal) string {
	match := cancelled.FindStringSubmatch(strings.TrimSpace(signal.Text))
	if len(match) == 0 {
		return ""
	}
	signal.Text = match[1]
	signal.Directed = true
	_, key, _ := Extract(signal, "")
	return key
}

func Extract(signal Signal, quote string) (Item, string, bool) {
	text := strings.TrimSpace(signal.Text)
	if text == "" || negative.MatchString(text) || cancelled.MatchString(text) {
		return Item{}, "", false
	}
	title := text
	reason := "请你处理"
	if quote != "" {
		quote = strings.TrimSpace(quote)
		if utf8.RuneCountInString(quote) < 2 || utf8.RuneCountInString(quote) > 80 || !strings.Contains(text, quote) {
			return Item{}, "", false
		}
		title = quote
		reason = "AI 识别的请求"
	} else if signal.Self {
		if !promise.MatchString(text) || strings.ContainsAny(text, "?？") {
			return Item{}, "", false
		}
		reason = "我的承诺"
	} else if !signal.Directed || !request.MatchString(text) {
		return Item{}, "", false
	}
	if signal.Self {
		reason = "我的承诺"
	}
	due, marker := deadline(text, signal.At)
	key := strings.Trim(strings.Replace(text, marker, "", 1), " ，,。！!？?")
	if utf8.RuneCountInString(key) < 5 || len(key) > 400 {
		key = ""
	}
	if runes := []rune(title); len(runes) > 64 {
		title = string(runes[:63]) + "…"
	}
	urgent := !signal.Self && blocked.MatchString(text)
	if urgent {
		reason = "催办或阻塞"
	}
	return Item{Title: title, Reason: reason, Due: due, Urgent: urgent}, key, true
}

func (item Item) Rank(now time.Time) int {
	if item.Due > 0 && item.Due <= now.Add(2*time.Hour).UnixMilli() {
		return 0
	}
	if item.Urgent {
		return 1
	}
	if item.Due > 0 && item.Due <= now.Add(24*time.Hour).UnixMilli() {
		return 2
	}
	if item.Due == 0 {
		return 3
	}
	return 4
}
