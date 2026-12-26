package store

import (
	"fmt"
	"strings"
	"testing"
	"time"

	"github.com/yintamaa/life-agent/pkg/memory"
)

func TestMemoryRepeatedStyle(t *testing.T) {
	ctx := t.Context()
	s := newStore(t)
	say := func(topic, text string) MemoryReceipt {
		t.Helper()
		r, err := s.ObserveStyle(ctx, topic, text)
		if err != nil {
			t.Fatal(err)
		}
		return r
	}
	for _, phrase := range []string{"先说结论", "请先给结论。", "结论先行"} {
		if r := say("one", phrase); r.Action != "" {
			t.Fatal("single topic counted twice", r)
		}
	}
	say("two", "先说结论")
	for i, phrase := range []string{"这次先说结论", "不要记住先说结论", "引用：先说结论", "#repo 先说结论", "先说结论？", "先给结论，然后写报告"} {
		if r := say(fmt.Sprint(i), phrase); r.Action != "" {
			t.Fatal(phrase, r)
		}
	}
	if len(memoryRows(t, s, "active")) != 0 {
		t.Fatal("too early")
	}
	r := say("three", "先给结论")
	if r.Action != "inferred" || r.Shared || r.Project != "" || !strings.Contains(s.Recall(ctx, ""), "回复先给结论") {
		t.Fatal(r)
	}
	if err := s.UndoMemory(ctx, r.ID, r.Updated); err != nil {
		t.Fatal(err)
	}
	for i := range 4 {
		say(fmt.Sprint(i), "先给结论")
	}
	if len(memoryRows(t, s, "active")) != 0 {
		t.Fatal("relearned dismissed style")
	}
	if r := learn(t, s, "以后回答先给结论", memory.Workspace{}, true); r.Action != "saved" {
		t.Fatal("explicit choice blocked", r)
	}
}

func TestMemoryStylePauseExpiryAndConflict(t *testing.T) {
	ctx := t.Context()
	s := newStore(t)
	say := func(topic, phrase string) {
		t.Helper()
		if _, err := s.ObserveStyle(ctx, topic, phrase); err != nil {
			t.Fatal(err)
		}
	}
	say("a", "中文回答")
	say("b", "中文回答")
	if err := s.SetLearning(ctx, false); err != nil {
		t.Fatal(err)
	}
	say("c", "中文回答")
	if err := s.SetLearning(ctx, true); err != nil {
		t.Fatal(err)
	}
	say("d", "中文回答")
	say("e", "用中文")
	say("f", "用英语")
	say("g", "中文回答")
	say("h", "中文回答")
	if _, err := s.db.Exec("UPDATE memory_styles SET observed=? WHERE topic='g'", time.Now().AddDate(0, 0, -8).UnixMilli()); err != nil {
		t.Fatal(err)
	}
	say("i", "中文回答")
	if len(memoryRows(t, s, "active")) != 0 {
		t.Fatal("pause, exception or expiry ignored")
	}
	say("j", "中文回复")
	if got := s.Recall(ctx, ""); !strings.Contains(got, "默认用中文回复") {
		t.Fatal(got)
	}
	learn(t, s, "以后回答用英语", memory.Workspace{}, true)
	for i := range 4 {
		say(fmt.Sprint(i), "用中文")
	}
	if got := s.Recall(ctx, ""); !strings.Contains(got, "回答用英语") || strings.Contains(got, "用中文") {
		t.Fatal(got)
	}
	if _, err := s.SaveKnowledge(ctx, Knowledge{Title: "排版", Body: "先给结论", Kind: "偏好", State: "active"}); err != nil {
		t.Fatal(err)
	}
	for i := range 3 {
		say(fmt.Sprint(i), "先说结论")
	}
	if len(memoryRows(t, s, "active")) != 2 {
		t.Fatal("manual rule duplicated")
	}
}

func TestMemoryStyleQuestionsOnlyStoreNormalizedOption(t *testing.T) {
	ctx, s := t.Context(), newStore(t)
	for i, phrase := range []string{"蓝莓和草莓哪个大？先给结论", "周末有几天？请先说结论", "水往哪边流？结论先行"} {
		r, err := s.ObserveStyle(ctx, fmt.Sprint(i), phrase)
		if err != nil || i < 2 && r != (MemoryReceipt{}) || i == 2 && (!r.WithQuestion || r.Action != "inferred" || r.Shared) {
			t.Fatal(i, r, err)
		}
		if i == 0 {
			var choice string
			if err := s.db.QueryRow("SELECT choice FROM memory_styles").Scan(&choice); err != nil || choice != "回复先给结论" {
				t.Fatal(choice, err)
			}
		}
	}
	rows := memoryRows(t, s, "active")
	if len(rows) != 1 || rows[0].Title != "回复先给结论" || rows[0].Body != rows[0].Title {
		t.Fatal(rows)
	}
}

func TestMemoryInferredStyleDoesNotCrossProjects(t *testing.T) {
	ctx, s := t.Context(), newStore(t)
	ws := memory.NewWorkspace("a", "docs", "/shared")
	moved := memory.NewWorkspace("a", "docs", "/other")
	peer := memory.NewWorkspace("b", "docs", "/shared")
	observe := func(w memory.Workspace, topic, text string) MemoryReceipt {
		t.Helper()
		r, err := s.ObserveProjectStyle(ctx, topic, text, w)
		if err != nil {
			t.Fatal(err)
		}
		return r
	}
	phrase := "分析不同方案，讲得通俗一点"
	for _, w := range []memory.Workspace{ws, peer, moved, {}} {
		for _, topic := range []string{"a", "a", "b"} {
			if r := observe(w, topic, phrase); r.Action != "" {
				t.Fatal("prematurely applied", r)
			}
		}
	}
	if r, _ := s.ObserveStyle(ctx, "c", phrase); r.Action != "" {
		t.Fatal("counted other scope", r)
	}
	if r := observe(memory.Workspace{}, "c", phrase); r.Action != "" {
		t.Fatal("detached project", r)
	}
	if len(memoryRows(t, s, "active")) != 0 {
		t.Fatal("shared votes before threshold")
	}
	r := observe(ws, "c", "请比较这两版，说人话")
	if r.Action != "inferred" || !r.Shared || !r.WithQuestion || r.Project != "docs" {
		t.Fatal(r)
	}
	for _, tt := range []struct {
		w            memory.Workspace
		text         string
		worker, want bool
	}{
		{ws, "请说说进度", true, true}, {ws, "本项目进展", false, true}, {ws, "进展", false, false},
		{peer, "#docs 进展", false, false}, {peer, "进展", true, false}, {moved, "进展", true, false}, {memory.Workspace{}, "进展", true, false},
	} {
		h, err := s.MemoryContext(ctx, tt.text, memory.PlanFor(tt.text, tt.w, tt.worker), 3600)
		if err != nil || strings.Contains(h.Text, "少用术语") != tt.want || strings.Contains(h.Text, "比较这两版") || strings.Contains(h.Text, "不同方案") {
			t.Fatal(tt, h, err)
		}
	}
	var votes, invalid int
	if err := s.db.QueryRow("SELECT COUNT(*), SUM(choice<>? OR instr(slot,'方案')<>0) FROM memory_styles", "回复用日常语言，少用术语").Scan(&votes, &invalid); err != nil || votes != 5 || invalid != 0 {
		t.Fatal(votes, invalid, err)
	}
	if err := s.UndoMemory(ctx, r.ID, r.Updated); err != nil {
		t.Fatal(err)
	}
	for i := range 4 {
		if observe(ws, fmt.Sprint(i), phrase).Action != "" {
			t.Fatal("undone inference returned")
		}
	}
	if observe(peer, "c", phrase).Action != "inferred" {
		t.Fatal("undo blocked a different project")
	}
	if got := learn(t, s, "本项目以后回复用日常语言，少用术语", ws, false); got.Action != "saved" || !got.Shared {
		t.Fatal(got)
	}
}
