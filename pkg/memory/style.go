package memory

import (
	"regexp"
	"strings"
	"unicode/utf8"
)

// A single "use English" may be local to one answer. Only the host that
// observes the same safe, complete request across independent topics in one scope
// may turn it into a default. No open-ended extraction or quoted examples.
type Style struct {
	Slot string
	Body string
}

func ResponseStyle(text string) (Style, bool) {
	if len(text) > 96 || strings.ContainsAny(text, "\n\r\t") {
		return Style{}, false
	}
	s := compact(strings.TrimPrefix(clean(text), "请"))
	switch s {
	case "用中文回答", "用中文回复", "用中文", "中文回复", "中文回答", "replyinchinese", "answerinchinese":
		return Style{"language", "默认用中文回复"}, true
	case "用英语回答", "用英文回答", "用英语回复", "用英文回复", "用英文", "用英语", "英文回复", "英文回答", "replyinenglish", "answerinenglish":
		return Style{"language", "默认用英文回复"}, true
	case "先说结论", "先给结论", "先写结论", "结论先行", "把结论放前面", "先说结果", "直接说结论", "先讲结论":
		return Style{"回复/order", "回复先给结论"}, true
	case "简短一点", "简短些", "简短点", "简洁一点", "简洁点", "简洁些", "简洁点就行", "精简一点", "精简点", "短一点", "太长了，简短点", "回复简短一点", "回答简短一点", "回复尽量简短", "简明扼要", "keepitshort":
		return Style{"回复/length", "回复尽量简短"}, true
	case "说人话", "用人话", "用大白话", "说得直白点", "说得直白一点", "讲得通俗一点", "少用术语", "不要用技术术语", "用日常语言解释", "回复用日常语言，少用术语", "inplainlanguage":
		return Style{"回复/wording", "回复用日常语言，少用术语"}, true
	case "给我实际入口", "给我入口", "告诉我在哪用", "告诉我在哪里用", "把入口给我", "附上使用入口", "汇报附上实际可用的入口":
		return Style{"汇报/access", "汇报附上实际可用的入口"}, true
	case "给我实测结果", "附上验证结果", "说清楚哪些没验证", "说清实测结果", "汇报说明实测结果和未验证项":
		return Style{"汇报/evidence", "汇报说明实测结果和未验证项"}, true
	}
	if choice, ok := fixedChoice(s); ok && strings.HasSuffix(choice.Slot, "/order") {
		return choice, true
	}
	return Style{}, false
}

var scopedQuestion = regexp.MustCompile(`(?i)项目|工作区|团队|转发|转给|别人|他[的们]|她[的们]|对方|示范|样例|这(题|道|个问题)|仅限|只要这|只需这|本题|本轮|原话|翻译|记忆|记住|忘记|忘掉|请勿|不要|不用|别再|\b(project|team|workspace|example|quote|translate|only|just|forget|remember)\b`)

var directRequest = regexp.MustCompile(`^(?:请|帮我|分析|对比|看看|总结|说说|列一下|解释|比较|讲讲|评估|检查)`)
var clauseSeparator = strings.NewReplacer("，", ",", "。", ",")

// StyleInTurn keeps only a fixed rendering option. A short separate
// request can accompany a question or a task. Neither is copied into memory.
func StyleInTurn(text string) (style Style, mixed, ok bool) {
	if s, ok := ResponseStyle(text); ok {
		return s, false, true
	}
	if s, ok := StyleAfterQuestion(text); ok {
		return s, true, true
	}
	if utf8.RuneCountInString(text) > 240 || strings.ContainsAny(text, "\n\r\t#@<>\x60{}\\/：:；;“”「」『』\"'‘’？?！!") || !EligibleSource(text) {
		return Style{}, false, false
	}
	left, right, found := strings.Cut(clauseSeparator.Replace(clean(text)), ",")
	if !found || strings.Contains(right, ",") {
		return Style{}, false, false
	}
	for _, pair := range [][2]string{{left, right}, {right, left}} {
		s, ok := ResponseStyle(pair[0])
		request := strings.TrimSpace(pair[1])
		if !ok || !directRequest.MatchString(request) || scopedQuestion.MatchString(request) || recurring.MatchString(request) || question.MatchString(request) {
			continue
		}
		if _, ambiguous := ResponseStyle(request); !ambiguous {
			return s, true, true
		}
	}
	return Style{}, false, false
}

// Only bounded dimensions are suitable for suppression fingerprints. A
// free-form slot may contain an entire statement, including after deletion.
func IsStyleSlot(slot string) bool {
	switch slot {
	case "language", "回复/order", "回复/length", "回复/wording", "汇报/access", "汇报/evidence",
		"周报/order", "日报/order", "月报/order", "报告/order", "汇报/order", "总结/order", "输出/order", "交付/order":
		return true
	}
	return false
}

// StyleAfterQuestion accepts a separate, complete request after one short
// question. Screen the whole turn, then return only a fixed style option.
func StyleAfterQuestion(text string) (Style, bool) {
	if utf8.RuneCountInString(text) > 240 || strings.ContainsAny(text, "\n\r\t#@<>\x60{}\\/：:；;“”「」『』\"'‘’") {
		return Style{}, false
	}
	head, tail, found := strings.Cut(strings.ReplaceAll(text, "？", "?"), "?")
	head = strings.TrimSpace(head)
	if !found || utf8.RuneCountInString(head) < 2 || strings.ContainsAny(head, "。！!") {
		return Style{}, false
	}
	style, ok := ResponseStyle(tail)
	if _, ambiguous := ResponseStyle(head); !ok || ambiguous || !EligibleSource(text) || scopedQuestion.MatchString(head) || recurring.MatchString(head) {
		return Style{}, false
	}
	return style, true
}

// Use the same dimensions for explicit overrides and manual entries.
func PreferenceSlot(text string) string {
	if v, ok := declaredChoice(text); ok {
		return v.Slot
	}
	if v, ok := fixedChoice(compact(unprefix(text))); ok {
		return v.Slot
	}
	if style, ok := ResponseStyle(unprefix(text)); ok {
		return style.Slot
	}
	return slotFor(text)
}

type preferenceKey struct {
	project, binding, title, dimension string
}

var tableFormat = regexp.MustCompile(`^(周报|日报|月报|报告|汇报|总结|回复|回答|答复|输出)(?:请|默认|都|统一)?(?:使用|用|改用|禁用|不使用|不用|不要用|禁止使用|不要使用)表格$`)

// Hand-written items have no stable slot. Resolve only unqualified,
// mutually exclusive defaults. A custom title can narrow the audience.
func competingDefault(hit Hit) (preferenceKey, bool) {
	if hit.Kind != "偏好" || hit.State != "active" || len(hit.Body) > 240 {
		return preferenceKey{}, false
	}
	body := clean(hit.Body)
	phrase := unprefix(body)
	// Do not strip qualifiers such as "本项目" from a private manual note.
	if projectCue.MatchString(body) || strings.ContainsAny(body, "\r\n#") {
		return preferenceKey{}, false
	}
	key := preferenceKey{project: hit.Project, binding: hit.Binding, title: clean(hit.Title)}
	if key.title == body || key.title == phrase {
		key.title = ""
	}
	if choice, ok := declaredChoice(body); ok {
		key.dimension = choice.Slot
	} else if choice, ok := fixedChoice(compact(phrase)); ok {
		key.dimension = choice.Slot
	} else if choice, ok := ResponseStyle(phrase); ok && choice.Slot == "language" {
		key.dimension = choice.Slot
	}
	return key, key.dimension != ""
}
