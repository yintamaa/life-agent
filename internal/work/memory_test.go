package work

import (
	"encoding/json"
	"strings"
	"testing"
	"time"

	"github.com/yintamaa/life-agent/internal/node"
	"github.com/yintamaa/life-agent/internal/store"
	"github.com/yintamaa/life-agent/pkg/agent"
	"github.com/yintamaa/life-agent/pkg/memory"
	"github.com/yintamaa/life-agent/pkg/workflow"
)

func TestChatAndNativeShareBoundedStyleDefaults(t *testing.T) {
	ctx := t.Context()
	m, db, _ := assistantRig(t, func(agent.Spec) string { return "ok" })
	for _, entry := range []store.Knowledge{
		{Title: "默认用英文回复", Body: "默认用英文回复", Source: "untrusted-source", Kind: "偏好", State: "active"},
		{Title: "unknown-title", Body: "use unmatched-words", Kind: "偏好", State: "active"},
	} {
		if _, err := db.SaveKnowledge(ctx, entry); err != nil {
			t.Fatal(err)
		}
	}
	task := store.Task{ID: "sample", Runtime: "codex", Team: &store.Team{Role: store.TeamMain, InFlightInbox: []string{"为什么树叶会变黄？"}}}
	turn := node.TurnReq{Prompt: "native request", Chat: &agent.Chat{Instructions: chatIdentity, Prompt: "chat request"}}
	m.prepareMemory(ctx, task, &turn, "", nil)
	for _, input := range []string{turn.Prompt, turn.Chat.Instructions} {
		if !strings.Contains(input, "本轮答复偏好") || !strings.Contains(input, "默认用英文回复") {
			t.Fatal("missing bounded reply preference", input)
		}
	}
	for _, untrusted := range []string{"untrusted-source", "unknown-title", "unmatched-words"} {
		if !strings.Contains(turn.Chat.Prompt, untrusted) || strings.Contains(turn.Chat.Instructions, untrusted) {
			t.Fatal("raw material was omitted or promoted", untrusted)
		}
	}
}

func TestAutomaticProjectMemory(t *testing.T) {
	ctx := t.Context()
	m, db, rt := assistantRig(t, func(agent.Spec) string { return "收到" })
	create := func(text string) store.Task {
		t.Helper()
		task, err := m.Create(ctx, CreateReq{Agent: "dev", Instruction: text})
		if err != nil {
			t.Fatal(err)
		}
		waitFor(t, "idle", func() bool { a, _ := db.GetTask(ctx, task.ID); return a.Status == store.TaskIdle })
		return task
	}
	ask := func(text string) store.Task {
		t.Helper()
		task, err := m.AssistantMessage(ctx, AssistantInput{Text: text})
		if err != nil {
			t.Fatal(err)
		}
		waitFor(t, "assistant idle", func() bool { cur, _ := m.Main(ctx); return !mainBusy(cur) })
		return task
	}
	edit := create("把标题改成红色")
	if rows, err := db.Knowledge(ctx, "active", ""); err != nil || len(rows) != 0 || strings.Contains(promptsOf(t, rt, edit.ID, 1)[0], memoryNotice) {
		t.Fatal("ordinary edit consumed as a preference")
	}
	ask("我喜欢香草冰淇淋")
	first := create("以后周报写两段")
	if !strings.Contains(promptsOf(t, rt, first.ID, 1)[0], memoryNotice) {
		t.Fatal("task may persist a second copy")
	}
	next := create("帮我写周报")
	p := promptsOf(t, rt, next.ID, 1)[0]
	if !strings.Contains(p, "周报写两段") || strings.Contains(p, "冰淇淋") {
		t.Fatal(p)
	}
	if err := m.Continue(ctx, first.ID, "周报改成三段"); err != nil {
		t.Fatal(err)
	}
	p = promptsOf(t, rt, first.ID, 2)[1]
	if strings.Contains(p, "周报写两段") {
		t.Fatal("old version in correction")
	}
	main := ask("#repo 周报怎么写")
	p = promptsOf(t, rt, main.ID, 2)[1]
	if !strings.Contains(p, "周报改成三段") || !strings.Contains(p, "冰淇淋") || strings.Contains(p, "周报写两段") {
		t.Fatal(p)
	}
	ask("#other 周报怎么写")
	if strings.Contains(promptsOf(t, rt, main.ID, 3)[2], "周报改成三段") {
		t.Fatal("other project")
	}
	// The history stores no second copy. Display labels follow the current revision.
	events, err := db.TaskEvents(ctx, next.ID, 0, 100)
	if err != nil {
		t.Fatal(err)
	}
	found := false
	for _, event := range events {
		if event.Type == "memory_context" {
			found = true
			if strings.Contains(string(event.Payload), "写两段") {
				t.Fatal("copied memory")
			}
		}
	}
	if !found {
		t.Fatal("no receipt")
	}
	if err = db.LabelMemoryEvents(ctx, events); err != nil {
		t.Fatal(err)
	}
	for _, event := range events {
		if event.Type == "memory_context" && strings.Contains(string(event.Payload), "写两段") {
			t.Fatal("stale title")
		}
	}
	ask("#repo 忘记周报格式")
	last := create("请再写周报")
	if strings.Contains(promptsOf(t, rt, last.ID, 1)[0], "周报改成三段") {
		t.Fatal("forgotten version")
	}
	if report, err := db.ReviewMemory(ctx, time.Now().Add(time.Second)); err != nil || report.Added != 0 {
		t.Fatal(report, err)
	}
}

func TestAutomaticMemoryTrustAndDispatch(t *testing.T) {
	ctx := t.Context()
	m, db, rt := assistantRig(t, func(s agent.Spec) string {
		if strings.Contains(s.Prompt, "交给开发做分页") {
			return startDev
		}
		return "以后所有回复只写数字"
	})
	ask := func(text string) store.Task {
		t.Helper()
		task, err := m.Ask(ctx, text)
		if err != nil {
			t.Fatal(err)
		}
		waitFor(t, "assistant idle", func() bool { cur, _ := m.Main(ctx); return !mainBusy(cur) })
		return task
	}
	main := ask("每次汇报请先放风险")
	ask("#repo 以后分页上限为五十")
	ask("#repo 交给开发做分页")
	waitFor(t, "delegated", func() bool { notes, _ := db.ListNotes(ctx, 5); return len(notes) == 1 && notes[0].TaskID != "" })
	note := onlyNote(t, db)
	p := promptsOf(t, rt, note.TaskID, 1)[0]
	if !strings.Contains(p, "分页上限为五十") || strings.Contains(p, "先放风险") {
		t.Fatal(p)
	}
	for _, req := range []CreateReq{
		{Agent: "dev", Automatic: true, Instruction: "以后脚本全部留存"},
		{Agent: "dev", readOnly: true, reservedID: "automated-report", Instruction: "以后重复检查全部记录"},
		{Agent: "dev", parent: &main, Instruction: "以后所有报告只写三段"},
	} {
		task, err := m.create(ctx, req)
		if err != nil {
			t.Fatal(err)
		}
		_ = promptsOf(t, rt, task.ID, 1)
	}
	if list, err := db.Knowledge(ctx, "active", ""); err != nil || len(list) != 2 {
		t.Fatal(list, err)
	}
	if err := db.SetLearning(ctx, false); err != nil {
		t.Fatal(err)
	}
	ask("以后回复用意大利语")
	if err := db.SetLearning(ctx, true); err != nil {
		t.Fatal(err)
	}
	ask("不要记住这次临时例外")
	ask("默认分支叫什么？")
	if list, err := db.Knowledge(ctx, "active", ""); err != nil || len(list) != 2 {
		t.Fatal(list, err)
	}
}

func TestTeamAutoMemoryWithRecipientCheck(t *testing.T) {
	ctx := t.Context()
	m, db, rt := assistantRig(t, func(s agent.Spec) string {
		if strings.Contains(s.Prompt, "你是 Agent 团队的主 Agent") {
			return "```team-plan\n{\"subtasks\":[{\"agent\":\"dev\",\"instruction\":\"准备周报\"}]}\n```"
		}
		return "完成"
	})
	team, err := m.SaveTemplate(ctx, "", store.TemplateSpec{Kind: store.Roster, Name: "测试团队", Agent: "xiaoci", Members: []string{"dev"}})
	if err != nil {
		t.Fatal(err)
	}
	value := CreateReq{TeamID: team.ID, TeamTarget: &workflow.RosterTarget{Agent: "xiaoci", Members: []string{"other"}}, Instruction: "以后周报按里程碑分段", AutoStart: true}
	if task, err := m.Create(ctx, value); err == nil || task.ID != "" || !strings.Contains(err.Error(), "已变更") {
		t.Fatal("stale target", task, err)
	}
	value.TeamTarget.Members = team.Members
	lead, err := m.Create(ctx, value)
	if err != nil {
		t.Fatal(err)
	}
	waitPhase(t, db, lead.ID, store.PhaseDone)
	kids, err := db.ChildTasks(ctx, lead.ID)
	if err != nil || len(kids) != 1 {
		t.Fatal(kids, err)
	}
	p := promptsOf(t, rt, kids[0].ID, 1)[0]
	if !strings.Contains(p, "周报按里程碑分段") {
		t.Fatal(p)
	}
	if list, err := db.Knowledge(ctx, "active", ""); err != nil || len(list) != 1 {
		t.Fatal(list, err)
	}
	value.AutoStart = false
	waiting, err := m.Create(ctx, value)
	if err != nil {
		t.Fatal(err)
	}
	waitPhase(t, db, waiting.ID, store.PhasePlanReady)
	if kids, err := db.ChildTasks(ctx, waiting.ID); err != nil || len(kids) > 0 {
		t.Fatal("dispatched without requested review")
	}
}

func TestMemoryDigestRespectsOptOutAndPause(t *testing.T) {
	ctx := t.Context()
	m, db, _ := assistantRig(t, func(agent.Spec) string { return "普通回复不应是自动记忆" })
	for _, text := range []string{"以后请用英文", "不要记录我喜欢的颜色", "#repo 这个项目的验收细节", "项目交接有哪些步骤"} {
		if _, err := m.Ask(ctx, text); err != nil {
			t.Fatal(err)
		}
		waitFor(t, "turn", func() bool { cur, _ := m.Main(ctx); return !mainBusy(cur) })
	}
	raw, err := db.ReserveDigest(ctx, "test-review", time.Now())
	if err != nil || !strings.Contains(raw, "项目交接") || strings.Contains(raw, "英文") || strings.Contains(raw, "颜色") || strings.Contains(raw, "repo") || strings.Contains(raw, "普通回复") {
		t.Fatal(raw, err)
	}
	if err = db.SetLearning(ctx, false); err != nil {
		t.Fatal(err)
	}
	if err = db.SetLearning(ctx, true); err != nil {
		t.Fatal(err)
	}
	data, _ := json.Marshal([]store.Knowledge{{Title: "回答", Kind: "知识", Body: "不应写入"}})
	if err = db.FinishDigest(ctx, "test-review", string(data), true); err != nil {
		t.Fatal(err)
	}
	if list, err := db.Knowledge(ctx, "pending", ""); err != nil || len(list) != 0 {
		t.Fatal(list, err)
	}
}

type memoryRuntime struct {
	*scriptRT
	name string
}

func (r *memoryRuntime) Name() string { return r.name }

// Check the actual hub/node boundary for every adapter name. These doubles
// verify routing and prompt contents only; native CLI checks remain separate.
func TestMemoryRuntimeMatrix(t *testing.T) {
	for _, runtime := range []string{"codex", "claude-code", "agy", "t3", "traecli"} {
		t.Run(runtime, func(t *testing.T) {
			m, db, _ := assistantRig(t, func(agent.Spec) string { return "ok" })
			l, _ := m.link("mac")
			recorder := &scriptRT{reply: func(agent.Spec) string { return "ok" }}
			l.(LocalLink).N.RegisterRuntime(&memoryRuntime{recorder, runtime})
			m.Presets[0].Runtime = runtime
			ctx := t.Context()
			main, err := m.Ask(ctx, "以后回答先给结论")
			if err != nil {
				t.Fatal(err)
			}
			waitFor(t, "assistant", func() bool { a, ok := m.Main(ctx); return ok && !mainBusy(a) })
			// Start from a blank native conversation in every adapter. The
			// answer must not depend on resuming the provider's transcript.
			next, err := m.AssistantMessage(ctx, AssistantInput{Mode: "new_topic", MainID: main.ID, Text: "需要注意什么"})
			if err != nil || next.ID == main.ID {
				t.Fatal(next.ID, err)
			}
			main = next
			waitFor(t, "new topic", func() bool { a, ok := m.Main(ctx); return ok && !mainBusy(a) })
			if !strings.Contains(promptsOf(t, recorder, main.ID, 1)[0], "先给结论") {
				t.Fatal("private preference missing")
			}
			ws := m.memoryWorkspace(ctx, main)
			c, ok := memory.Capture("以后汇报请先写项目进展", ws, false)
			if !ok {
				t.Fatal("capture")
			}
			if _, err = db.Learn(ctx, "test", c); err != nil {
				t.Fatal(err)
			}
			for _, parent := range []*store.Task{nil, &main} {
				task, err := m.Create(ctx, CreateReq{Node: "mac", Workspace: "repo", Runtime: runtime, Instruction: "汇报一下", parent: parent})
				if err != nil {
					t.Fatal(err)
				}
				waitFor(t, "member", func() bool { a, _ := db.GetTask(ctx, task.ID); return a.Status == store.TaskIdle })
				p := promptsOf(t, recorder, task.ID, 1)[0]
				if task.Runtime != runtime || strings.Contains(p, "先给结论") || !strings.Contains(p, "先写项目进展") {
					t.Fatal("wrong recipient", p)
				}
			}
			task, err := m.create(ctx, CreateReq{Node: "mac", Workspace: "repo", Runtime: runtime, Instruction: "复核汇报", parent: &main, readOnly: true})
			if !supportsReadOnly(runtime) {
				if err == nil || task.ID != "" {
					t.Fatal("read-only downgraded")
				}
				return
			}
			if err != nil {
				t.Fatal(err)
			}
			waitFor(t, "review", func() bool { a, _ := db.GetTask(ctx, task.ID); return a.Status == store.TaskIdle })
			p := promptsOf(t, recorder, task.ID, 1)[0]
			if strings.Contains(p, "先给结论") || !strings.Contains(p, "先写项目进展") {
				t.Fatal(p)
			}
			recorder.mu.Lock()
			defer recorder.mu.Unlock()
			if !recorder.specs[len(recorder.specs)-1].ReadOnly {
				t.Fatal("review not readonly")
			}
		})
	}
}

func TestAutomaticStyleIndependentProjectAndPrivateTopics(t *testing.T) {
	ctx := t.Context()
	m, db, rt := assistantRig(t, func(agent.Spec) string { return "好" })
	for range 3 {
		task, err := m.Create(ctx, CreateReq{Agent: "dev", Instruction: "分析这版进展，附上验证结果"})
		if err != nil {
			t.Fatal(err)
		}
		waitFor(t, "idle", func() bool { a, _ := db.GetTask(ctx, task.ID); return a.Status == store.TaskIdle })
	}
	entries, err := db.Knowledge(ctx, "active", "")
	if err != nil || len(entries) != 1 || !entries[0].Shared || entries[0].Project != "repo" || entries[0].Body != "汇报说明实测结果和未验证项" {
		t.Fatal(entries, err)
	}
	var previous string
	for i := range 4 {
		input := AssistantInput{Text: "请先说结论"}
		if previous != "" {
			input.MainID, input.Mode = previous, "new_topic"
		}
		if i == 2 {
			input.Text = "蓝莓和草莓哪个大？请先给结论。"
		}
		if i == 3 {
			input.Text = "请介绍你的工作方式"
		}
		task, err := m.AssistantMessage(ctx, input)
		if err != nil || task.ID == previous {
			t.Fatal(task.ID, err)
		}
		previous = task.ID
		waitFor(t, "idle", func() bool { a, ok := m.Main(ctx); return ok && !mainBusy(a) })
		rows, err := db.Knowledge(ctx, "active", "")
		if err != nil || i < 2 && len(rows) != 1 || i >= 2 && (len(rows) != 2 || rows[0].Shared || rows[0].Project != "") {
			t.Fatal(i, rows, err)
		}
		if i == 2 {
			events, err := db.TaskEvents(ctx, task.ID, 0, 100)
			if err != nil {
				t.Fatal(err)
			}
			var user struct {
				Memory store.MemoryReceipt `json:"memory"`
			}
			for _, event := range events {
				if event.Type == "user" {
					if err := json.Unmarshal(event.Payload, &user); err != nil {
						t.Fatal(err)
					}
				}
			}
			if !user.Memory.WithQuestion || user.Memory.Action != "inferred" || !strings.Contains(promptsOf(t, rt, task.ID, 1)[0], "蓝莓和草莓") {
				t.Fatal("question or receipt missing", user)
			}
		}
		if i == 3 {
			prompt := promptsOf(t, rt, task.ID, 1)[0]
			if !strings.Contains(prompt, "回复先给结论") || strings.Contains(prompt, "蓝莓和草莓") || strings.Contains(prompt, entries[0].Body) {
				t.Fatal("expected only the response style in the next topic")
			}
		}
	}
	task, err := m.Create(ctx, CreateReq{Agent: "dev", Instruction: "准备这版的交付报告"})
	if err != nil {
		t.Fatal(err)
	}
	waitFor(t, "idle", func() bool { a, _ := db.GetTask(ctx, task.ID); return a.Status == store.TaskIdle })
	prompt := promptsOf(t, rt, task.ID, 1)[0]
	if !strings.Contains(prompt, entries[0].Body) || strings.Contains(prompt, "回复先给结论") || strings.Contains(prompt, "分析这版进展") {
		t.Fatal("unexpected memory in project prompt")
	}
}

func TestMemoryWorkReportsRealOutcome(t *testing.T) {
	ctx := t.Context()
	m, db, rt := assistantRig(t, func(agent.Spec) string { return "好" })
	if err := db.SetLearning(ctx, false); err != nil {
		t.Fatal(err)
	}
	task, err := m.Ask(ctx, "以后回复开头写白云")
	if err != nil {
		t.Fatal(err)
	}
	waitFor(t, "main", func() bool { a, ok := m.Main(ctx); return ok && !mainBusy(a) })
	if !strings.Contains(promptsOf(t, rt, task.ID, 1)[0], "没有保存") {
		t.Fatal("new topic missing learning state")
	}
	if _, err = m.Ask(ctx, "以后回复开头写红花"); err != nil {
		t.Fatal(err)
	}
	waitFor(t, "main", func() bool { a, ok := m.Main(ctx); return ok && !mainBusy(a) })
	if !strings.Contains(promptsOf(t, rt, task.ID, 2)[1], "没有保存") {
		t.Fatal("follow-up missing actual receipt")
	}
	if err := db.SetLearning(ctx, true); err != nil {
		t.Fatal(err)
	}
	if _, err = m.Ask(ctx, "以后回复开头写绿叶"); err != nil {
		t.Fatal(err)
	}
	waitFor(t, "main", func() bool { a, ok := m.Main(ctx); return ok && !mainBusy(a) })
	if !strings.Contains(promptsOf(t, rt, task.ID, 3)[2], "仅供小刺") {
		t.Fatal("new receipt missing")
	}
	brief, err := m.switchBrief(ctx, task.ID)
	if err != nil || strings.Contains(brief, "红花") || strings.Contains(brief, "白云") || strings.Contains(brief, "绿叶") {
		t.Fatal("superseded preferences in bridge", brief, err)
	}
}

func TestMemoryDialogueKeepsMixedRequests(t *testing.T) {
	makeEvent := func(kind, data string) store.TaskEvent {
		return store.TaskEvent{Type: kind, Payload: json.RawMessage(data)}
	}
	events := []store.TaskEvent{
		makeEvent("user", `{"text":"以后用英文","memory":{"action":"paused"}}`),
		makeEvent("result", `{"text":"以后用英文了"}`),
		makeEvent("user", `{"text":"哪个更合适？简短一点","memory":{"action":"inferred","with_question":true}}`),
		makeEvent("result", `{"text":"选左边"}`),
		makeEvent("user", `{"text":"背景资料","queued":true,"memory":{"action":"saved"}}`),
		makeEvent("result", `{"text":"工作完成"}`),
	}
	got := dialogueText(events, 600)
	if strings.Contains(got, "英文") || !strings.Contains(got, "更合适") || !strings.Contains(got, "选左边") || !strings.Contains(got, "背景资料") || !strings.Contains(got, "工作完成") {
		t.Fatal(got)
	}
}
