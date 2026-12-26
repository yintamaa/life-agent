package memory

import (
	"slices"
	"testing"
)

func TestMemoryFilterSceneKeepsScopeAndDefaults(t *testing.T) {
	pref := func(id, body string) Hit {
		return Hit{Knowledge: Knowledge{ID: id, Updated: 7, State: "active", Kind: "偏好", Title: body, Body: body}}
	}
	hits := []Hit{pref("sales", "汇报时给出已验证的入口"), pref("ux", "讨论产品时先看能否顺利完成任务"), pref("lang", "默认使用英文")}
	for q, want := range map[string][]string{
		"小鸟为什么能飞？": {"lang:default"},
		"项目进展如何":   {"sales:delivery", "lang:default"},
		"电脑联调结束，平板仍需补测，准备怎么讲？":      {"sales:delivery", "lang:default"},
		"怎么同步一下照片？":                 {"lang:default"},
		"这两个页面怎么选？":                 {"ux:product", "lang:default"},
		"给我一个关于交互的交付报告":             {"sales:default", "ux:default", "lang:default"},
		"你对我的了解有哪些":                 {"sales:default", "ux:default", "lang:default"},
		"How is the rollout going?": {"sales:delivery", "lang:default"},
	} {
		var got []string
		for _, r := range Plan(q).Context(hits, 3600).Included {
			got = append(got, r.ID+":"+r.Reason)
		}
		if !slices.Equal(got, want) {
			t.Errorf("%q: %v, want %v", q, got, want)
		}
	}
	hits[0].Relevant = true
	if r := Plan("某个标题").Context(hits, 3600).Included; len(r) != 2 || r[0].Reason != "match" {
		t.Fatal(r)
	}
	ws := NewWorkspace("node", "docs", "/repo")
	hits[1].Project, hits[1].Binding = ws.Name, ws.Key
	if r := PlanFor("无关", ws, true).Context(hits, 3600).Included; len(r) != 1 || r[0].Reason != "project" || r[0].ID != "ux" {
		t.Fatal(r)
	}
}

func TestMemoryLegacyNaturalChoiceOnlyUsesNewValue(t *testing.T) {
	old := Hit{Knowledge: Knowledge{ID: "old", Title: "以后工作台只显示短名称", Body: "以后工作台只显示短名称", Kind: "偏好", State: "active", Updated: 1}, Slot: "exact/工作台只显示短名称", Relevant: true}
	newer := Hit{Knowledge: Knowledge{ID: "new", Title: "工作台以后只显示全名", Body: "工作台以后只显示全名", Kind: "偏好", State: "active", Updated: 2}, Slot: "工作台/display"}
	detail := Hit{Knowledge: Knowledge{ID: "detail", Title: "工作台详情以后显示短名称", Body: "工作台详情以后显示短名称", Kind: "偏好", State: "active", Updated: 3}}
	r := Plan("工作台只显示短名称").Context([]Hit{detail, old, newer}, 3600).Included
	if len(r) != 2 || r[0].ID != "detail" || r[1].ID != "new" {
		t.Fatal(r)
	}
}
