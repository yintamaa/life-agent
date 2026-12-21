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
	Accepted       bool
}

type Suggestion struct {
	Line   int    `json:"line"`
	Quote  string `json:"quote"`
	Advice string `json:"advice,omitempty"`
}

type Item struct {
	Title  string `json:"title"`
	Reason string `json:"reason"`
	Advice string `json:"advice,omitempty"`
	Due    int64  `json:"due"`
	Day    string `json:"day,omitempty"`
	Urgent bool   `json:"urgent"`
}

var (
	request   = regexp.MustCompile(`麻烦.+|请你|请帮|请.{0,12}(确认|提交|看|回复|处理|审批|评审|提供|整理|跟进|反馈|发给|补充|更新|同步)|能否|可以帮|需要你|帮忙|帮我|你能|辛苦.{0,8}(看|确认|处理|发|跟进|提交|整理)|等你|等着你|你来|确认一下|看一下|给我.{0,6}(结论|反馈)|(?i:\b(?:can you|could you|would you|please) )`)
	cancelled = regexp.MustCompile(`^(?:取消|撤销|已取消)[：:]\s*(.+)$`)
	promise   = regexp.MustCompile(`我(?:这边)?(?:会|来|负责|保证|稍后|一会|晚点|待会|尽快|马上|再|先|下班前|今天|明天|今晚|明晚|后天|[本下]?周[一二三四五六日]|下午|上午|晚上|中午|早上|[0-9]{1,2}[点:：])|(?:稍后|一会儿?|晚点|待会儿?|今天|明天|后天|今晚|明晚|下班前|[本下]?周[一二三四五六日])我(?:这边)?|(?i:\bi (?:will|can take)|\bi['’]ll )`)
	blocked   = regexp.MustCompile(`等你|等着你|卡在|阻塞|紧急|尽快|马上|加急|急用|火急|(?i:\b(?:blocked|urgent|asap)\b)`)
	negative  = regexp.MustCompile(`无需|不用|不需要|已取消|已解决|已完成|我已经|不必|别再|仅供参考|已经.{0,8}(给|发|做|看|查|处理|确认|提交)|已(提交|发出|发送|处理|确认)|(?i:\b(?:no need|never mind|already done|please don't|please do not)\b)`)
	notUrgent = regexp.MustCompile(`不着急|不急|不紧急|非紧急|不阻塞|(?i:\b(?:not urgent|no rush|not blocked)\b)`)
	dayAction = regexp.MustCompile(`截止|最晚|下班前|之前|完成|提交|交付|回复|答复|给我|给你|发给|发你|发我|确认|处理|整理|同步|反馈|跟进|评审|(?i:\bby\b)`)
	explicit  = regexp.MustCompile(`(?i)^(?:todo|待办|提醒我)\s*[：:]\s*(.{2,})$`)
	action    = regexp.MustCompile(`给|发送|发一下|发下|发我|发你|把.{1,24}发|做|看|查|跟进|改|处理|回复|答复|确认|解决|补|提交|提供|反馈|评审|审批|负责|整理|验证|交付|同步|更新|安排|完成|联系|推进|修复|上线|检查|协调|核对|申请|审核|拍板|签字|决定|汇总|梳理|分析|调研|准备|拟定|起草|撰写|总结|对比|复盘|评估|对齐|拉会|修订|(?i:\b(?:send|check|review|confirm|submit|update|fix|share|reply|finish|deliver|schedule|prepare|follow up|summarize|draft|approve|decide|compare)\b)`)
	reported  = regexp.MustCompile("```|(?m)^\\s*[>“「]|示例[：:]|比如[：:]|转发[：:]|说[：:「“]|请你吃|请你喝|麻烦你了|谢谢你帮|感谢.{0,6}帮|(?i:\\b(?:example|fwd):)")
	clock     = regexp.MustCompile(`(今天|明天|后天)?\s*(上午|早上|中午|下午|晚上)?\s*([01]?[0-9]|2[0-3]|十[一二]?|[一二两三四五六七八九])([:：]([0-5][0-9])|点(半|[0-5]?[0-9]分)?)\s*(之前|以前|截止|前|为止)?`)
	otherDate = regexp.MustCompile(`昨天|昨日|[0-9](日|号)|[0-9]{3,}[:：点]|(?:2[4-9]|[3-9][0-9])[:：点]|[:：][6-9][0-9]`)
)

func deadline(text string, at time.Time) (int64, string, string) {
	day, date, ok := calendarDay(text, at)
	if !ok {
		return 0, "", ""
	}
	matches := clock.FindAllStringSubmatch(text, 2)
	if len(matches) == 0 && date != "" && (dayAction.MatchString(text) || action.MatchString(text) || explicit.MatchString(text)) {
		return 0, day.Format(time.DateOnly), date
	}
	if len(matches) != 1 {
		return 0, "", ""
	}
	match := matches[0]
	if match[7] == "" && !strings.Contains(text, "截止") && !strings.Contains(text, "最晚") || strings.Contains(text, match[0]+"的") {
		return 0, "", ""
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
	if match[2] == "下午" || match[2] == "晚上" || match[2] == "中午" || (match[2] == "" && strings.HasSuffix(date, "晚")) {
		if hour < 12 {
			hour += 12
		}
	} else if match[2] == "" && hour > 0 && hour < 8 && strings.Contains(match[4], "点") {
		return 0, "", ""
	}
	due := time.Date(day.Year(), day.Month(), day.Day(), hour, minute, 0, 0, at.Location())
	marker := match[0]
	if date != "" && !strings.Contains(marker, date) && strings.Contains(text, date+marker) {
		marker = date + marker
	}
	return due.UnixMilli(), day.Format(time.DateOnly), marker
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

func (signal Signal) CanCapture(quote string) bool {
	text := strings.TrimSpace(signal.Text)
	if (!signal.Self && !signal.Directed) || excluded(text) || utf8.RuneCountInString(text) > 400 || IsAcceptance(text) || !signal.Self && commitment(text) {
		return false
	}
	return signal.Accepted && IsOffer(text) || explicit.MatchString(text) || !uncertain.MatchString(text) && (quote != "" || action.MatchString(text))
}

func Extract(signal Signal, quote string) (Item, string, bool) {
	text := strings.TrimSpace(signal.Text)
	if text == "" || excluded(text) || IsAcceptance(text) {
		return Item{}, "", false
	}
	title := text
	reason := "请你处理"
	if IsOffer(text) {
		if !signal.Accepted || !signal.Directed || signal.Self {
			return Item{}, "", false
		}
		reason = "我已接手"
	} else if quote != "" {
		quote = strings.TrimSpace(quote)
		if utf8.RuneCountInString(quote) < 2 || utf8.RuneCountInString(quote) > 80 || !strings.Contains(text, quote) {
			return Item{}, "", false
		}
		title = quote
		reason = "AI 识别的请求"
		if signal.Self {
			reason = "我的承诺"
		}
	} else if todo := explicit.FindStringSubmatch(text); todo != nil && (signal.Self || signal.Directed) {
		title = strings.TrimSpace(todo[1])
		reason = "明确待办"
	} else if signal.Self {
		if !commitment(text) {
			return Item{}, "", false
		}
		reason = "我的承诺"
	} else if !signal.Directed || !directRequest(text) {
		return Item{}, "", false
	}
	due, day, marker := deadline(text, signal.At)
	key := strings.Trim(strings.Replace(text, marker, "", 1), " ，,。！!？?")
	if utf8.RuneCountInString(key) < 5 || utf8.RuneCountInString(key) > 400 {
		key = ""
	}
	if runes := []rune(title); len(runes) > 64 {
		title = string(runes[:63]) + "…"
	}
	urgent := !signal.Self && blocked.MatchString(text) && !notUrgent.MatchString(text)
	if urgent {
		reason = "催办或阻塞"
	}
	return Item{Title: title, Reason: reason, Advice: Advice(title, ""), Due: due, Day: day, Urgent: urgent}, key, true
}

func (item Item) Rank(now time.Time) int {
	if item.Day != "" && item.Day < now.Format(time.DateOnly) || item.Due > 0 && item.Due <= now.Add(2*time.Hour).UnixMilli() {
		return 0
	}
	if item.Urgent {
		return 1
	}
	if item.Day == now.Format(time.DateOnly) || item.Due > 0 && item.Due <= now.Add(24*time.Hour).UnixMilli() {
		return 2
	}
	if item.Due == 0 && item.Day == "" {
		return 3
	}
	return 4
}

type Summary struct {
	Late    int `json:"late"`
	Urgent  int `json:"urgent"`
	Today   int `json:"today"`
	Undated int `json:"undated"`
}

func (summary *Summary) Add(item Item, now time.Time) {
	today := now.Format(time.DateOnly)
	switch {
	case item.Due > 0 && item.Due <= now.UnixMilli(), item.Day != "" && item.Day < today:
		summary.Late++
	case item.Rank(now) < 2:
		summary.Urgent++
	case item.Day == today:
		summary.Today++
	case item.Day == "":
		summary.Undated++
	}
}
