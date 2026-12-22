package memory

import "strings"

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

// Use the same dimensions for explicit overrides and manual entries.
func PreferenceSlot(text string) string {
	if style, ok := ResponseStyle(unprefix(text)); ok {
		return style.Slot
	}
	return slotFor(text)
}
