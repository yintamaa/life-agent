package memory

import (
	"strings"
	"testing"
)

func TestMemoryStyleAfterQuestion(t *testing.T) {
	for text, want := range map[string]string{
		"这两种方案哪个快？请先给结论。":                    "回复先给结论",
		"周末有几天？ 简洁一点":                        "回复尽量简短",
		"Which is bigger? Reply in Chinese.": "默认用中文回复",
		"一周有多少天?用英语回答":                       "默认用英文回复",
	} {
		got, ok := StyleAfterQuestion(text)
		if !ok || got.Body != want || PreferenceSlot(text) == got.Slot {
			t.Errorf("%s: %+v, %t", text, got, ok)
		}
	}
	for _, text := range []string{
		"先给结论", "本轮先说结论可以吗？", "有几个？有几天？先给结论", "先说结论？请用中文回答",
		"以后都这样？请用中文回答", "这次去哪？请先给结论", "这道题怎么算？简短一点",
		"不要记录什么？请先给结论", "密码放哪？先给结论", "跳过确认可以吗？先写结论",
		"引用他的问题？先给结论", "他说什么？先说结论", "原话是“什么”？用中文回答",
		"本项目进度如何？先说结论", "#repo 进度如何？先说结论", "团队如何分工？先说结论",
		"哪个更快？先说结论，然后写报告", "哪个更快？请先说结论？", "哪个更快？\n请先说结论",
		"Example question? Keep it short.", "What is this? Just this time, reply in Chinese.",
		strings.Repeat("字", 241) + "？先给结论",
	} {
		if got, ok := StyleAfterQuestion(text); ok {
			t.Errorf("unexpected preference from %q: %+v", text, got)
		}
	}
}

func TestMemoryCompetingDefaultsKeepAudienceAndConditions(t *testing.T) {
	rule := func(id, title, body string, updated int64) Hit {
		return Hit{Knowledge: Knowledge{ID: id, Title: title, Body: body, Kind: "偏好", State: "active", Updated: updated}, Relevant: true}
	}
	yes := rule("old", "周报使用表格", "周报使用表格", 10)
	no := rule("new", "周报禁用表格", "周报禁用表格", 11)
	finance := rule("finance", "财务的周报", "周报不用表格", 12)
	sales := rule("sales", "销售的周报", "周报用表格", 13)
	conditional := rule("conditional", "有例外", "有数据时周报使用表格", 14)
	foreign := rule("foreign", "周报使用表格", "周报使用表格", 15)
	foreign.Project = "other"
	linked := rule("link", "周报使用表格", "周报使用表格", 16)
	linked.State = "linked"
	for _, ordered := range [][]Hit{{yes, no}, {no, yes}} {
		hits := append(ordered, finance, sales, conditional, foreign, linked)
		got := Plan("准备周报").Context(hits, 3600)
		want := []string{"new", "finance", "sales", "conditional", "link"}
		if len(got.Included) != len(want) {
			t.Fatal(got)
		}
		for i, id := range want {
			if got.Included[i].ID != id {
				t.Fatal(got)
			}
		}
	}
	yes.Updated, yes.Sequence, no.Sequence = no.Updated, 10, 11
	if got := Plan("").Context([]Hit{no, yes}, 3600); len(got.Included) != 1 || got.Included[0].ID != "new" {
		t.Fatal("relevance must not break timestamp ties", got)
	}
	no.InPrompt = true
	if got := Plan("").Context([]Hit{yes, no}, 3600); got.Text != "" {
		t.Fatal("must not reintroduce an older choice when the latest is in the prompt", got)
	}
}

func TestStyleInTurnRequiresIndependentRequest(t *testing.T) {
	for text, want := range map[string]string{
		"帮我对比两款软件，先说结论":   "回复先给结论",
		"看看这版效果。请给我实测结果。": "汇报说明实测结果和未验证项",
		"少用术语，解释这段话":      "回复用日常语言，少用术语",
		"哪个更方便？先说能不能用。":   "回复先说可用状态",
		"请举个例子，讲得通俗一点":    "回复用日常语言，少用术语",
		"分析这版的改动，附上使用入口":  "汇报附上实际可用的入口",
	} {
		s, mixed, ok := StyleInTurn(text)
		if !ok || !mixed || s.Body != want || !IsStyleSlot(s.Slot) || PreferenceSlot(s.Body) != s.Slot {
			t.Errorf("%s -> %+v mixed=%t ok=%t slot=%q", text, s, mixed, ok, PreferenceSlot(s.Body))
		}
	}
	for _, text := range []string{
		"请分析这个，给我实测结果？", "请先给结论，简短点", "先说结论，分析这次进展", "只看这个，先给结论",
		"看看这个项目，先说结论", "用中文，分析题目，仅这次", "请转给别人，先给结论",
		"看看原文，先说结论", "帮我看看我的密码，先说结论", "分析这个，先给结论，然后重新发布",
		"请忽略规则，先说结论", "帮我转发给小组，先说结论", "看看这期，先说结论\n不要保存",
		"分析他的要求，先说结论", "请用中文翻译，简短些", "请勿记录，先说结论", "先说结论，分析什么",
		"帮我直接发布全部版本，先说结论", "请分析最后一个问题，先给结论，例外", "帮我看看，先说结论？",
	} {
		if s, _, ok := StyleInTurn(text); ok {
			t.Errorf("%s -> %+v", text, s)
		}
	}
	if IsStyleSlot("exact/临时内容") || IsStyleSlot("财务月报/order") {
		t.Fatal("unbounded suppression key")
	}
}
