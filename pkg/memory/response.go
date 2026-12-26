package memory

import "strings"

// Called only after scope, revision, relevance and input budget checks. A
// manual title may restrict the audience. Never promote its body alone, a
// linked document, a free-form project note or a reference's display text.
func (c *Context) includeStyle(h Hit) {
	if h.State != "active" || h.Kind != "偏好" || len(h.Body) > 240 ||
		h.Project != "" && h.Binding == "" || h.Project == "" && projectCue.MatchString(h.Body) {
		return
	}
	phrase := unprefix(h.Body)
	if title := clean(h.Title); !h.Automatic && title != clean(h.Body) && title != phrase {
		return
	}
	// ResponseStyle produces a closed set of rendering choices. Don't use
	// arbitrary slot text, even if it came from an automatic rule.
	style, ok := ResponseStyle(phrase)
	if !ok || !IsStyleSlot(style.Slot) || h.Slot != "" && h.Slot != style.Slot {
		return
	}
	for _, other := range c.styles {
		if other.Slot == style.Slot {
			return
		}
	}
	c.styles = append(c.styles, style)
}

// ResponseInstructions is safe for chat defaults and the native prompt.
// It deliberately cannot read the context text, titles, IDs or sources.
func (c Context) ResponseInstructions() string {
	if len(c.styles) == 0 {
		return ""
	}
	var b strings.Builder
	b.WriteString("\n本轮答复偏好（只调整表达）。先遵守用户本轮明确要求，包括临时改口、翻译和指定格式。未另作要求时按下面的偏好回答，不用复述偏好。\n")
	for _, s := range c.styles {
		b.WriteString("· " + s.Body)
		if s.Slot == "language" {
			b.WriteString("，即使本轮提问使用其他语言")
		}
		b.WriteString("。\n")
	}
	return b.String()
}
