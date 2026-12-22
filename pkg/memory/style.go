package memory

import (
	"regexp"
	"strings"
	"unicode/utf8"
)

// A single "use English" may be local to one answer. Only the host that
// observes the same safe, complete request across independent personal topics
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
	case "先说结论", "先给结论", "先写结论", "结论先行", "把结论放前面":
		return Style{"回复/order", "回复先给结论"}, true
	case "简短一点", "简短些", "简短点", "简洁一点", "简洁点", "简洁些", "回复简短一点", "回答简短一点", "简明扼要", "keepitshort":
		return Style{"回复/length", "回复尽量简短"}, true
	}
	return Style{}, false
}

var scopedQuestion = regexp.MustCompile(`(?i)项目|工作区|团队|转发|示范|样例|这(题|道|个问题)|仅限|只要这|只需这|本题|本轮|原话|翻译|记忆|记住|忘记|忘掉|请勿|不要|不用|别再|\b(project|team|workspace|example|quote|translate|only|just|forget|remember)\b`)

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
	if m := tableFormat.FindStringSubmatch(phrase); m != nil {
		key.dimension = m[1] + "/table"
	} else if choice, ok := ResponseStyle(phrase); ok && choice.Slot == "language" {
		key.dimension = choice.Slot
	}
	return key, key.dimension != ""
}
