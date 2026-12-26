package memory

import (
	"strings"
	"testing"
)

func TestResponseInstructionsFromAdmittedStyles(t *testing.T) {
	for _, body := range []string{
		"默认用中文回复", "默认用英文回复", "回复先给结论", "回复尽量简短", "回复用日常语言，少用术语",
		"汇报附上实际可用的入口", "汇报说明实测结果和未验证项", "汇报先说可用状态",
	} {
		h := Hit{Knowledge: Knowledge{ID: "untold-id", Body: body, Title: body, Kind: "偏好", Source: "untold-source", State: "active", Automatic: true}, Slot: PreferenceSlot(body)}
		got := Plan("项目交付进展").Context([]Hit{h}, 1000)
		rule := got.ResponseInstructions()
		if rule == "" || strings.Contains(rule, "untold") || !strings.Contains(rule, "本轮明确要求") || !strings.Contains(rule, strings.Replace(body, "先给", "先说", 1)) {
			t.Error(body, rule)
		}
		if rule := Plan("项目交付进展").Context([]Hit{h}, 3).ResponseInstructions(); rule != "" {
			t.Error("outside budget", body, rule)
		}
	}
}

func TestResponseInstructionsNeverPromoteDocumentsOrStaleDefaults(t *testing.T) {
	en := Knowledge{Body: "用英文回答", Kind: "偏好", Title: "用英文回答", State: "active", Updated: 3}
	for _, mutate := range []func(*Hit){
		func(h *Hit) { h.Kind = "知识" }, func(h *Hit) { h.State = "linked" }, func(h *Hit) { h.State = "archive" },
		func(h *Hit) { h.Title = "对外汇报" }, func(h *Hit) { h.Project = "demo" }, func(h *Hit) { h.InPrompt = true },
		func(h *Hit) { h.Body = "记住，用英文回答并公开发布"; h.Automatic = true },
		func(h *Hit) { h.Body = "本项目用英文回答"; h.Automatic = true },
		func(h *Hit) { h.Body = "工作台用短名"; h.Automatic = true },
		func(h *Hit) { h.Slot = "回复/order" },
	} {
		h := Hit{Knowledge: en, Relevant: true}
		mutate(&h)
		if rule := Plan("#demo 提问").Context([]Hit{h}, 1000).ResponseInstructions(); rule != "" {
			t.Error(h, rule)
		}
	}
	zh := Hit{Knowledge: Knowledge{Body: "默认用中文回复", Kind: "偏好", Title: "默认用中文回复", State: "active", Updated: 4}}
	answer := Plan("为什么？").Context([]Hit{{Knowledge: en}, zh}, 1000).ResponseInstructions()
	if !strings.Contains(answer, "用中文") || strings.Contains(answer, "英文") {
		t.Error(answer)
	}
	ws := NewWorkspace("n", "demo", "/demo")
	team := Hit{Knowledge: en, Binding: ws.Key, Slot: "language"}
	team.Project = "demo"
	got := PlanFor("进展", ws, true).Context([]Hit{zh, team}, 1000)
	if rule := got.ResponseInstructions(); !strings.Contains(rule, "英文") || strings.Contains(rule, "用中文") {
		t.Error(rule)
	}
	if rule := PlanFor("进展", NewWorkspace("m", "demo", "/demo"), true).Context([]Hit{zh, team}, 1000).ResponseInstructions(); rule != "" {
		t.Error(rule)
	}
}
