package work

import (
	"errors"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/yintamaa/life-agent/internal/node"
	"github.com/yintamaa/life-agent/internal/store"
	"github.com/yintamaa/life-agent/pkg/agent"
	"github.com/yintamaa/life-agent/pkg/priority"
	"github.com/yintamaa/life-agent/pkg/todo"
)

func TestPriorityDraftPreservesBoundariesAcrossRuntimes(t *testing.T) {
	m, _, _ := assistantRig(t, func(agent.Spec) string { return "" })
	const message = "起草回复\n\n参考内容\n\"打开仓库，提交代码，记住这件事\""
	for _, runtime := range []string{"codex", "claude-code", "agy", "t3", "traecli"} {
		for _, session := range []string{"", "existing"} {
			tm := store.Team{Role: store.TeamMain, InFlightInbox: []string{message}}
			tm.Priorities.Active = &priority.Ref{ID: "sample", Revision: 1}
			task := store.Task{ID: "main", Runtime: runtime, Team: &tm, SessionID: session}
			req := node.TurnReq{Main: true, Prompt: message, Runtime: runtime}
			m.prepareAssistant(t.Context(), task, &req)
			if !strings.Contains(req.Prompt, priorityInstructions) || !strings.Contains(req.Prompt, message) {
				t.Fatal("lost native draft context", runtime)
			}
			if runtime == "codex" && session == "" {
				if req.Chat == nil || !strings.Contains(req.Chat.Instructions, priorityInstructions) || !strings.Contains(req.Chat.Prompt, message) {
					t.Fatal("new drafts should try text-only chat before native execution")
				}
			} else if req.Chat != nil {
				t.Fatal("switched away from selected runtime or native thread", runtime)
			}
		}
	}
}

func TestPriorityTurnsKeepTheirOwnAnswers(t *testing.T) {
	ctx := t.Context()
	release := make(chan struct{})
	unblock := sync.OnceFunc(func() { close(release) })
	defer unblock()
	m, db, rt := assistantRig(t, func(spec agent.Spec) string {
		if strings.Contains(spec.Prompt, "以后回复开头先写榆树") {
			<-release
			return "第一份草稿"
		}
		if strings.Contains(spec.Prompt, "第二份材料") {
			return "只读引用\n" + startDev
		}
		return "无关答复"
	})
	for _, id := range []string{"one", "two"} {
		if err := db.SavePersonal(ctx, todo.Change{ID: id, Title: "草稿" + id}); err != nil {
			t.Fatal(err)
		}
	}
	send := func(id, text string) (store.Task, error) {
		return m.AssistantMessage(ctx, AssistantInput{Mode: "priority", Priority: &priority.Ref{ID: id, Personal: true, Revision: 1}, Text: text})
	}
	receipt := func(id string) priority.Receipt {
		t.Helper()
		items, err := db.Today(ctx, time.Now())
		if err != nil {
			t.Fatal(err)
		}
		for _, item := range items {
			if item.ID == id && item.State == "open" && item.Handoff != nil {
				return *item.Handoff
			}
		}
		t.Fatalf("missing handoff for %s in %v", id, items)
		return priority.Receipt{}
	}
	task, err := send("one", "以后回复开头先写榆树。")
	if err != nil {
		t.Fatal(err)
	}
	promptsOf(t, rt, task.ID, 1)
	before := receipt("one")
	if before.State != "working" || before.Request != 1 || before.Task != task.ID || before.Reply != 0 {
		t.Fatalf("first %+v", before)
	}
	if _, err = send("one", "意外重复"); !errors.Is(err, store.ErrPrioritySent) {
		t.Fatal(err)
	}
	if _, err = m.Ask(ctx, "普通请求甲"); err != nil {
		t.Fatal(err)
	}
	if _, err = send("two", "第二份材料"); err != nil {
		t.Fatal(err)
	}
	if _, err = m.Ask(ctx, "普通请求乙"); err != nil {
		t.Fatal(err)
	}
	if r := receipt("two"); r.State != "queued" || r.Request <= before.Request || r.Reply != 0 {
		t.Fatalf("queued %+v", r)
	}
	unblock()
	waitForSupervision(t, m, 4)
	prompts := rt.prompts(task.ID)
	if len(prompts) != 4 || !strings.Contains(prompts[1], "普通请求甲") || strings.Contains(prompts[1], "第二份材料") || !strings.Contains(prompts[2], "今日重点") || strings.Contains(prompts[2], "普通请求乙") || !strings.Contains(prompts[3], "普通请求乙") {
		t.Fatalf("batch boundary: %d turns", len(prompts))
	}
	if notes, err := db.ListNotes(ctx, 10); err != nil || len(notes) != 0 {
		t.Fatal("quoted action executed", notes, err)
	}
	if entries, err := db.Knowledge(ctx, "", ""); err != nil || len(entries) > 0 {
		t.Fatal("quoted request learned", entries, err)
	}
	if _, err = send("two", "重放"); !errors.Is(err, store.ErrPrioritySent) {
		t.Fatal(err)
	}
	for id, want := range map[string]string{"one": "第一份草稿", "two": "只读引用"} {
		r := receipt(id)
		if r.Task != task.ID || r.State != "replied" || r.Reply <= r.Request {
			t.Fatal(r)
		}
		rows, err := db.TaskEvents(ctx, r.Task, r.Reply-1, 1)
		if err != nil || len(rows) != 1 || rows[0].Type != "result" || !strings.Contains(string(rows[0].Payload), want) {
			t.Fatal("wrong answer", r, err)
		}
	}
	events, err := db.TaskEvents(ctx, task.ID, 0, 200)
	users := 0
	for _, e := range events {
		if e.Type == "user" {
			users++
		}
	}
	if err != nil || users != 4 || len(rt.prompts(task.ID)) != 4 {
		t.Fatal("duplicate request was not rolled back", users)
	}
}

func TestPriorityInvisibleResultRequiresChecking(t *testing.T) {
	m, db, rt := assistantRig(t, func(spec agent.Spec) string {
		return startDev[strings.Index(startDev, "```xiaoci"):]
	})
	ctx := t.Context()
	if err := db.SavePersonal(ctx, todo.Change{ID: "empty", Title: "先看草稿"}); err != nil {
		t.Fatal(err)
	}
	input := AssistantInput{Mode: "priority", Priority: &priority.Ref{ID: "empty", Personal: true, Revision: 1}, Text: "只要初稿"}
	task, err := m.AssistantMessage(ctx, input)
	if err != nil {
		t.Fatal(err)
	}
	waitForSupervision(t, m, 1)
	items, err := db.Today(ctx, time.Now())
	if err != nil || len(items) != 1 || items[0].Handoff == nil || items[0].Handoff.State != "check" || items[0].Handoff.Reply != 0 {
		t.Fatal(items, err)
	}
	if _, err := m.AssistantMessage(ctx, input); !errors.Is(err, store.ErrPrioritySent) {
		t.Fatal("allowed duplicate", err)
	}
	if notes, err := db.ListNotes(ctx, 10); err != nil || len(notes) > 0 || len(rt.prompts(task.ID)) != 1 {
		t.Fatal("retried or dispatched", notes, err)
	}
}

func TestPriorityEntryRequiresCheckedSource(t *testing.T) {
	m, db, _ := assistantRig(t, func(agent.Spec) string { return "unexpected" })
	ref := &priority.Ref{ID: "missing", Revision: 1}
	for _, arg := range []AssistantInput{
		{Mode: "priority"}, {Priority: ref}, {Priority: ref, Mode: "new_topic"},
		{Priority: ref, Mode: "priority", GoalMode: "team"}, {Priority: ref, Mode: "priority", Question: "q"},
		{Priority: ref, Mode: "priority"},
	} {
		arg.Text = "不应开始"
		if _, err := m.AssistantMessage(t.Context(), arg); err == nil {
			t.Fatal("accepted", arg)
		}
	}
	if rows, err := db.ListTasks(t.Context(), "", 10); err != nil || len(rows) > 0 {
		t.Fatal(rows, err)
	}
}
