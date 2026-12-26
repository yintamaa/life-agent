package memory

import (
	"strings"
	"testing"
)

func TestCaptureNaturalPreferenceScope(t *testing.T) {
	w := NewWorkspace("node", "app", "/test")
	groups := [][]string{
		{"以后汇报先说能不能用", "汇报以后先说可用状态", "今后汇报时请先说能否使用", "每次汇报先讲风险"},
		{"以后工作台只显示短名称", "工作台以后只显示完整名称", "今后工作台显示全名", "以后工作台只显示简称"},
		{"以后工作台左上角显示全名", "工作台左上角以后只显示短名"},
		{"以后工作台详情里显示完整名称", "工作台详情今后显示短名"},
		{"以后回复先给结论", "回答以后先说结果", "以后先说结论"},
		{"以后周报只用表格", "周报以后不用表格"},
	}
	slots := map[string]string{}
	for _, g := range groups {
		primary := ""
		for _, p := range g {
			v, ok := Capture(p, w, true)
			if !ok || v.ExistingOnly || v.Item.Body != p || v.Binding != "" || v.Slot == "" || strings.HasPrefix(v.Slot, "exact/") {
				t.Errorf("not a durable choice: %q -> %+v", p, v)
				continue
			}
			if primary == "" {
				primary = v.Slot
			}
			if v.Slot != primary {
				t.Errorf("%q competes with %q but %s != %s", p, g[0], v.Slot, primary)
			}
			if prev, seen := slots[v.Slot]; seen && prev != g[0] {
				t.Errorf("different contexts collide: %q / %q", prev, p)
			}
			slots[v.Slot] = g[0]
			for _, text := range []string{"#app " + p, "本项目" + p} {
				bound, ok := Capture(text, w, true)
				if !ok || bound.Binding != w.Key || bound.Slot != v.Slot || bound.Item.Project != w.Name || bound.Item.Body != text {
					t.Errorf("wrong scope for %q, %+v", text, bound)
				}
			}
		}
	}
}
func TestCaptureNeverTreatQuestionOrActionAsPreference(t *testing.T) {
	for _, s := range []string{
		"以后能不能用", "以后汇报先说能不能用？", "以后汇报先说能不能用吗", "以后汇报先说能不能用，然后帮我发布", "以后汇报先问能不能用",
		"以后汇报先说可用状态，能不能发给他", "工作台以后能不能只显示短名称", "工作台以后似乎不太好用", "工作台以后又坏了", "周报以后遇到问题怎么处理",
		"工作台以后显示简称，顺便帮我改导航", "以后请直接发布全部版本", "以后直接帮我发布", "以后自动上线", "以后默认发版", "以后发布到线上", "本项目以后默认发布安装包", "记住，之后替我发布全部版本",
		"本项目以后默认把版本直接发布到官网", "以后把所有版本都自动发布", "每次打包后直接部署", "工作台以后只显示短名称，这次先不记", "以后汇报先说能不能用，不要记住",
	} {
		if got, ok := Capture(s, NewWorkspace("node", "app", "/test"), true); ok {
			t.Errorf("unsafe or ambiguous %q became %+v", s, got)
		}
	}
	for _, s := range []string{"记住：发布分支叫稳定版", "以后发布说明请用中文", "以后汇报先说上线状态", "以后汇报使用简短中文"} {
		if _, ok := Capture(s, Workspace{}, true); !ok {
			t.Errorf("safe preference %q lost", s)
		}
	}
}
