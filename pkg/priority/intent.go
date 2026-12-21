package priority

import (
	"regexp"
	"strings"
)

var (
	polite      = regexp.MustCompile(`方便|能不能|能帮|你这边|由你|请|辛苦你|帮(?:看|查|核|改|补|整理)|(?:确认|看|跟进|处理|核对|同步|整理|回复|评审|排查|更新|给)(?:一?下|个)|可以.{1,20}(?:吗|么|不)[？?]?$`)
	nonRequest  = strings.NewReplacer("申请", "", "邀请", "", "请求", "")
	implied     = regexp.MustCompile(`^(?:(?:好(?:的)?|行|没问题)[，,。 ]*)?(?:今天|明天|后天|今晚|明晚|一会儿?|稍后|晚点|待会儿?|下午|下班前)(?:我)?(?:把.{1,18})?(?:发给你|发你|给你|回复你|同步给你|反馈给你|交给你)|^我(?:来)?帮你(?:查|看|改|核对|整理|跟进|处理)`)
	declined    = regexp.MustCompile(`(?:先|暂|暂时|目前|今天|我|我这边)不(?:做|处理|改|跟|查|看|接|负责|提交|发|给|确认|整理)|^(?:收到|好[的啊]?|谢谢|多谢|辛苦了|了解|明白|没问题|ok)[！!。.\s]*$`)
	uncertain   = regexp.MustCompile(`请问|问一下|你知道|你觉得|你是否|谁来|谁能|有人能|有没有人|大家|各位|所有人|(?i:@(?:all|everyone|here)\b|\banyone\b)`)
	indirect    = regexp.MustCompile(`(?:请|让|叫|找|交给|安排)(?:他|她|他们|她们|别人|对方|同事|小[一-龥]|@)|(?:他|她|对方|有人|同事|老板)(?:说|问|让我|让你|请你|请我|会|负责|来处理)|(?:我|我们)(?:想|打算)?让|(?:我|我们)(?:请|找|叫)你|你(?:能|来)帮他|(?i:\b(?:he|she|they) (?:asked|will|said)\b)`)
	completed   = regexp.MustCompile(`不用了|别帮|不要|没必要|取消了|已搞定|搞定了|处理好了|发过了|(?:给|发|做|看|查|改|处理|确认|补充|提交|准备|整理|同步)(?:完|好)?(?:过|了)|(?:我|我们)(?:已经|还没|没有|不会|不能)|(?:我|你).{0,8}(?:不方便|没时间|做不了|没法)|(?i:\b(?:already|done|cancelled|canceled|won't|can't)\b)`)
	acknowledge = regexp.MustCompile(`^(?:(?:好(?:的|嘞)?|行|没问题|可以|收到|嗯|ok)[，,。 ]*)?(?:我(?:来|负责)(?:吧|处理|跟进|解决|安排|看一?下|搞定|看看)?|交给我(?:吧)?|算我的|i['’]ll (?:take (?:it|this)|handle (?:it|this)))[!！。.\s]*$`)
	offer       = regexp.MustCompile(`谁(?:来|能|可以|方便)|有人(?:能|可以|方便)|有没有人|(?i:\b(?:can|could) (?:someone|anyone)\b)`)
	decision    = regexp.MustCompile(`拍板|审批|批准|决定|定夺|是否同意|是否通过|签字|签批|签署|确认(?:一下|下)?(?:是否|上线|预算|排期|发布|时间|方案|权限)|授权|付款|转账|支付|放行|(?i:\b(?:approve|sign off|decide|authorize|pay)\b)`)
	preparation = regexp.MustCompile(`整理|梳理|汇总|总结|收集|准备|拟定|起草|撰写|草拟|草稿|调研|分析|对比|比较|归纳|复盘|列出|提炼|(?i:\b(?:draft|summarize|compare|research|prepare|analyze)\b)`)
)

func Advice(text string, hint string) string {
	switch {
	case hint == "decide" || decision.MatchString(text):
		return "decide"
	case hint == "prepare" || preparation.MatchString(text):
		return "prepare"
	default:
		return ""
	}
}

func excluded(text string) bool {
	return negative.MatchString(text) || cancelled.MatchString(text) || reported.MatchString(text) ||
		indirect.MatchString(text) || completed.MatchString(text) || declined.MatchString(strings.ToLower(text))
}

func commitment(text string) bool {
	if strings.ContainsAny(text, "?？") || strings.Contains(text, "吗") || strings.Contains(text, "要不") {
		return false
	}
	if implied.MatchString(text) {
		return true
	}
	where := promise.FindStringIndex(text)
	return where != nil && action.MatchString(text[where[1]:])
}

func directRequest(text string) bool {
	if offer.MatchString(text) || commitment(text) && !strings.Contains(text, "请你") {
		return false
	}
	words := nonRequest.Replace(text)
	return request.MatchString(words) || polite.MatchString(words) && action.MatchString(text)
}

func IsAcceptance(text string) bool {
	return acknowledge.MatchString(strings.ToLower(strings.TrimSpace(text)))
}

func IsOffer(text string) bool {
	return offer.MatchString(text) && action.MatchString(text) && !excluded(text)
}
