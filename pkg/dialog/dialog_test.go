package dialog

import (
	"strings"
	"testing"
)

func TestConversationOrWork(t *testing.T) {
	for _, m := range []string{"你好", "用三句话解释日落", "刚才说的两个字是什么？", "翻译一下：Good morning"} {
		if !Eligible(m) {
			t.Fatal(m)
		}
	}
	for _, m := range []string{"", "查一下费用", "请读取 sample.txt 文件", "帮我发给他们", "今天的天气", "Search for two sources", strings.Repeat("字", 2001)} {
		if Eligible(m) {
			t.Fatal(m)
		}
	}
	if got := Prompt("新请求", "旧回答", "偏好"); !strings.HasSuffix(got, "新请求") || strings.Count(got, "旧回答") != 1 || !strings.Contains(got, "偏好") {
		t.Fatal(got)
	}
	for _, partial := range []string{"`", "```xiao", "```xiaoci\n[secret]"} {
		if got := Visible("先看看\n" + partial); got != "先看看" {
			t.Fatal(got)
		}
	}
}
