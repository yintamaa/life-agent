package work

import (
	"context"
	"errors"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/yintamaa/life-agent/internal/node"
	"github.com/yintamaa/life-agent/internal/store"
	"github.com/yintamaa/life-agent/internal/triage"
	"github.com/yintamaa/life-agent/pkg/agent"
)

// assistantRig: a hub with presets "xiaoci" (小刺) and "dev" on one in-process
// node whose runtime answers from reply().
func assistantRig(t *testing.T, reply func(sp agent.Spec) string) (*Manager, *store.Store, *scriptRT) {
	t.Helper()
	supervisionDelay = 30 * time.Millisecond
	tri, _ := triage.New(triage.Config{})
	st, err := store.Open(filepath.Join(t.TempDir(), "hub.db"), tri)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { st.Close() })
	m := New(st)
	t.Cleanup(m.Wait)
	m.Presets = []Preset{
		{Name: "xiaoci", Title: "小刺", Node: "mac", Workspace: "repo", Runtime: "claude-code"},
		{Name: "dev", Title: "开发", Node: "mac", Workspace: "repo", Runtime: "claude-code"},
	}
	m.Assistant.Agent = "xiaoci"
	rt := &scriptRT{reply: reply}
	mac, err := node.New(node.Config{Name: "mac", DataDir: t.TempDir(), Workspaces: []node.Workspace{{Name: "repo", Path: t.TempDir()}}}, m, "/bin/true")
	if err != nil {
		t.Fatal(err)
	}
	mac.RegisterRuntime(rt)
	ctx, cancel := context.WithCancel(context.Background())
	t.Cleanup(cancel)
	go mac.Serve(ctx)
	m.Attach(LocalLink{N: mac})
	return m, st, rt
}

func waitFor(t *testing.T, what string, ok func() bool) {
	t.Helper()
	deadline := time.Now().Add(5 * time.Second)
	for !ok() {
		if time.Now().After(deadline) {
			t.Fatalf("timed out waiting for %s", what)
		}
		time.Sleep(15 * time.Millisecond)
	}
}

// A note can be visible before its asynchronous report reaches the main
// session. Wait for the receipt before cleanup waits for background work.
func waitForSupervision(t *testing.T, m *Manager, minTurns int) {
	t.Helper()
	waitFor(t, "supervision answered", func() bool {
		m.teamMu.Lock()
		defer m.teamMu.Unlock()
		main, ok := m.Main(t.Context())
		return ok && main.Team.Turns >= minTurns && !mainBusy(main) && len(main.Team.Signals) == 0
	})
}

// promptsOf waits until the task's runtime saw at least n prompts.
func promptsOf(t *testing.T, rt *scriptRT, id string, n int) []string {
	t.Helper()
	waitFor(t, "prompts of "+id, func() bool { return len(rt.prompts(id)) >= n })
	return rt.prompts(id)
}

func onlyNote(t *testing.T, st *store.Store) store.Note {
	t.Helper()
	ns, err := st.ListNotes(context.Background(), 10)
	if err != nil || len(ns) != 1 {
		t.Fatalf("notes %+v err %v", ns, err)
	}
	return ns[0]
}

const startDev = "好的，我让开发去加。\n```xiaoci\n" +
	`[{"op":"start","title":"给列表加分页","agent":"dev","instruction":"在 repo 里给 /api/tasks 加分页参数 limit/offset","done_when":["接口支持 limit 和 offset","有单元测试"]}]` + "\n```"

// The whole loop: the user asks, 小刺 starts a note, the agent's first answer
// misses a criterion, 小刺 sends it back, the second answer passes and 小刺
// accepts it. Only 小刺's turns and the note's turns run; the user is never asked.
func TestAssistantDispatchReviewRework(t *testing.T) {
	var mu sync.Mutex
	reviews := 0
	var notices []Notice
	var m *Manager
	var st *store.Store
	m, st, rt := assistantRig(t, func(sp agent.Spec) string {
		switch {
		case strings.Contains(sp.Prompt, "你是「小刺」"):
			return startDev
		case strings.Contains(sp.Prompt, "## 督办") && strings.Contains(sp.Prompt, "待你验收"):
			mu.Lock()
			reviews++
			n := reviews
			mu.Unlock()
			id := onlyNote(t, st).ID
			if n == 1 {
				return "测试还没写，打回。\n```xiaoci\n" + `[{"op":"review","note":"` + id + `","verdict":"rework","checks":[{"criterion":"接口支持 limit 和 offset","met":true},{"criterion":"有单元测试","met":false,"evidence":"结果里没提测试"}],"feedback":"补上分页的单元测试"}]` + "\n```"
			}
			return "都达标了。\n```xiaoci\n" + `[{"op":"review","note":"` + id + `","verdict":"accepted","checks":[{"criterion":"接口支持 limit 和 offset","met":true},{"criterion":"有单元测试","met":true,"evidence":"tasks_test.go"}]}]` + "\n```"
		case strings.Contains(sp.Prompt, "验收没通过"):
			return "补了测试 tasks_test.go，go test 通过。"
		case strings.Contains(sp.Prompt, "## 便签任务"):
			return "加好了 limit/offset。"
		}
		return "嗯。"
	})
	ctx := context.Background()
	m.OnNotice = func(n Notice) { mu.Lock(); notices = append(notices, n); mu.Unlock() }

	main, err := m.Ask(ctx, "给任务列表加分页")
	if err != nil {
		t.Fatal(err)
	}
	if main.Team == nil || main.Team.Role != store.TeamMain || main.Team.Generation != 1 || main.Title != "小刺 · 第 1 代" {
		t.Fatalf("main %+v", main)
	}
	brief := promptsOf(t, rt, main.ID, 1)[0]
	for _, want := range []string{"你是「小刺」", "`dev`（开发）", "```xiaoci", "## 当前便签", "## 用户说\n给任务列表加分页"} {
		if !strings.Contains(brief, want) {
			t.Fatalf("brief missing %q:\n%s", want, brief)
		}
	}

	waitFor(t, "note accepted", func() bool {
		ns, _ := st.ListNotes(ctx, 10)
		return len(ns) == 1 && ns[0].State == store.NoteClosed
	})
	n := onlyNote(t, st)
	if n.Outcome != store.OutcomeAccepted || n.Round != 1 || len(n.Checks) != 2 || !n.Checks[1].Met || n.MainID != main.ID ||
		n.Checks[0].Criterion != "接口支持 limit 和 offset" {
		t.Fatalf("note %+v", n)
	}
	task, _ := st.GetTask(ctx, n.TaskID)
	if task.Status != store.TaskDone || task.ParentID != main.ID || task.Team == nil || task.Team.Role != store.TeamNote {
		t.Fatalf("note task %+v", task)
	}
	ps := rt.prompts(n.TaskID)
	if len(ps) != 2 || !strings.Contains(ps[0], "完成标准：\n1. 接口支持 limit 和 offset\n2. 有单元测试") ||
		!strings.Contains(ps[1], "补上分页的单元测试") || !strings.Contains(ps[1], "未达标：有单元测试（结果里没提测试）") {
		t.Fatalf("note prompts %q", ps)
	}
	waitFor(t, "main idle", func() bool {
		mt, _ := st.GetTask(ctx, main.ID)
		return mt.Status == store.TaskIdle && mt.Team.Turns == 3
	})
	evs, _ := st.TaskEvents(ctx, main.ID, 0, 200)
	var sup, acts int
	for _, e := range evs {
		switch e.Type {
		case EvSupervision:
			sup++
		case EvActions:
			acts++
		}
	}
	if sup != 2 || acts != 3 {
		t.Fatalf("supervision %d, action events %d", sup, acts)
	}
	// No per-turn pings for 小刺 or its notes: only the acceptance reaches the user.
	mu.Lock()
	defer mu.Unlock()
	if len(notices) != 1 || notices[0].Kind != "assistant_done" || notices[0].Title != "给列表加分页" {
		t.Fatalf("notices %+v", notices)
	}
}

// A bad action block goes back to 小刺 with the problems; the follow-up
// is fixed and runs.
func TestAssistantActionErrorsGoBack(t *testing.T) {
	m, st, rt := assistantRig(t, func(sp agent.Spec) string {
		switch {
		case strings.Contains(sp.Prompt, "动作有问题"):
			return startDev
		case strings.Contains(sp.Prompt, "你是「小刺」"):
			return "```xiaoci\n" + `[{"op":"start","title":"x","agent":"ghost","instruction":"y","done_when":[]}]` + "\n```"
		case strings.Contains(sp.Prompt, "## 便签任务"):
			return "好了"
		}
		return "收到"
	})
	ctx := context.Background()
	main, err := m.Ask(ctx, "做点事")
	if err != nil {
		t.Fatal(err)
	}
	waitFor(t, "note started after fix", func() bool {
		ns, _ := st.ListNotes(ctx, 10)
		return len(ns) == 1 && ns[0].State == store.NoteReview
	})
	waitForSupervision(t, m, 3)
	ps := promptsOf(t, rt, main.ID, 2)
	if len(ps) < 2 || !strings.Contains(ps[1], `没有名为 "ghost" 的 Agent`) || !strings.Contains(ps[1], "done_when 要有 1～5 条完成标准") {
		t.Fatalf("second main prompt should carry the errors: %q", ps)
	}
}

// Past the rework limit a note goes to the user instead of looping.
func TestAssistantReworkLimit(t *testing.T) {
	var st *store.Store
	var m *Manager
	var nmu sync.Mutex
	var notices []Notice
	m, st, _ = assistantRig(t, func(sp agent.Spec) string {
		switch {
		case strings.Contains(sp.Prompt, "你是「小刺」"):
			return startDev
		case strings.Contains(sp.Prompt, "待你验收"):
			id := onlyNote(t, st).ID
			return "```xiaoci\n" + `[{"op":"review","note":"` + id + `","verdict":"rework","feedback":"还不行"}]` + "\n```"
		}
		return "做了"
	})
	m.Assistant.MaxRework = 1
	m.OnNotice = func(n Notice) { nmu.Lock(); notices = append(notices, n); nmu.Unlock() }
	ctx := context.Background()
	if _, err := m.Ask(ctx, "做"); err != nil {
		t.Fatal(err)
	}
	waitFor(t, "needs user", func() bool {
		ns, _ := st.ListNotes(ctx, 10)
		return len(ns) == 1 && ns[0].State == store.NoteNeedsUser
	})
	n := onlyNote(t, st)
	if n.Round != 2 || !strings.Contains(n.Reason, "打回 1 次仍不达标") {
		t.Fatalf("note %+v", n)
	}
	waitFor(t, "user notified", func() bool {
		nmu.Lock()
		defer nmu.Unlock()
		for _, x := range notices {
			if x.Kind == "assistant" {
				return true
			}
		}
		return false
	})
	// The user takes it from here: accepting closes it and tells 小刺.
	if err := m.NoteAction(ctx, n.ID, "accept", ""); err != nil {
		t.Fatal(err)
	}
	if n, _ = st.GetNote(ctx, n.ID); n.State != store.NoteClosed || n.Outcome != store.OutcomeAccepted {
		t.Fatalf("after user accept %+v", n)
	}
	waitForSupervision(t, m, 4)
}

// Handoff: generation 2 gets a briefing, generation 1 retires, open notes move over.
func TestAssistantHandoff(t *testing.T) {
	var st *store.Store
	var m *Manager
	m, st, rt := assistantRig(t, func(sp agent.Spec) string {
		switch {
		case strings.Contains(sp.Prompt, "## 交接"):
			return "我是第 2 代小刺，接手了「给列表加分页」。"
		case strings.Contains(sp.Prompt, "你是「小刺」"):
			return startDev
		case strings.Contains(sp.Prompt, "待你验收"):
			return "先放着。" // no review: the note stays open across the handoff
		}
		return "做了"
	})
	ctx := context.Background()
	first, err := m.Ask(ctx, "给任务列表加分页")
	if err != nil {
		t.Fatal(err)
	}
	// Wait until 小刺 has read the 督办 about the note and answered (turn 2).
	waitFor(t, "note in review, supervision answered", func() bool {
		ns, _ := st.ListNotes(ctx, 10)
		mt, _ := st.GetTask(ctx, first.ID)
		return len(ns) == 1 && ns[0].State == store.NoteReview && mt.Status == store.TaskIdle && mt.Team.Turns >= 2 && len(mt.Team.Signals) == 0
	})
	// Re-running the end of an already applied turn changes nothing.
	mt, _ := st.GetTask(ctx, first.ID)
	m.teamMu.Lock()
	m.afterMainTurn(ctx, mt)
	m.teamMu.Unlock()
	if ns, _ := st.ListNotes(ctx, 10); len(ns) != 1 {
		t.Fatalf("an applied answer ran again: %d notes", len(ns))
	}
	next, err := m.Handoff(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if next.Team.Generation != 2 || next.Title != "小刺 · 第 2 代" {
		t.Fatalf("next %+v", next)
	}
	cur, ok := m.Main(ctx)
	if !ok || cur.ID != next.ID {
		t.Fatalf("main pointer %+v", cur)
	}
	old, _ := st.GetTask(ctx, first.ID)
	if !old.Team.Retired || old.Status != store.TaskDone {
		t.Fatalf("old %+v", old)
	}
	if n := onlyNote(t, st); n.MainID != next.ID {
		t.Fatalf("note not handed over: %+v", n)
	}
	p := promptsOf(t, rt, next.ID, 1)[0]
	for _, want := range []string{"第 2 代", "## 交接", "「给列表加分页」待你验收", "这一轮不要派新活"} {
		if !strings.Contains(p, want) {
			t.Fatalf("handoff prompt missing %q:\n%s", want, p)
		}
	}
	// Let generation 2's first turn finish before the rig shuts down.
	waitFor(t, "gen 2 settled", func() bool {
		nt, _ := st.GetTask(ctx, next.ID)
		return nt.Status == store.TaskIdle && !nt.Team.Awaiting
	})
}

// 小刺 can't pass a note with an unmet criterion, and can't touch a note
// that waits for the user.
func TestAssistantReviewGuards(t *testing.T) {
	var st *store.Store
	var m *Manager
	var mu sync.Mutex
	reviews := 0
	m, st, rt := assistantRig(t, func(sp agent.Spec) string {
		switch {
		case strings.Contains(sp.Prompt, "你是「小刺」"):
			return startDev
		case strings.Contains(sp.Prompt, "有完成标准没达到"):
			id := onlyNote(t, st).ID
			return "```xiaoci\n" + `[{"op":"review","note":"` + id + `","verdict":"needs_user","feedback":"测试没写，需要你决定要不要补"}]` + "\n```"
		case strings.Contains(sp.Prompt, "用户说"):
			id := onlyNote(t, st).ID // tries to sneak past the user
			return "```xiaoci\n" + `[{"op":"review","note":"` + id + `","verdict":"accepted","checks":[{"criterion":"x","met":true},{"criterion":"y","met":true}]}]` + "\n```"
		case strings.Contains(sp.Prompt, "待你验收"):
			id := onlyNote(t, st).ID
			mu.Lock()
			reviews++
			mu.Unlock()
			return "```xiaoci\n" + `[{"op":"review","note":"` + id + `","verdict":"accepted","checks":[{"criterion":"a","met":true},{"criterion":"b","met":false}]}]` + "\n```"
		}
		return "做了"
	})
	ctx := context.Background()
	main, err := m.Ask(ctx, "做")
	if err != nil {
		t.Fatal(err)
	}
	waitFor(t, "needs user", func() bool {
		ns, _ := st.ListNotes(ctx, 10)
		return len(ns) == 1 && ns[0].State == store.NoteNeedsUser
	})
	waitFor(t, "main settled", func() bool {
		mt, _ := st.GetTask(ctx, main.ID)
		return !mainBusy(mt)
	})
	if _, err := m.Ask(ctx, "那就算了，直接通过吧"); err != nil {
		t.Fatal(err)
	}
	waitFor(t, "guard reported", func() bool {
		for _, p := range rt.prompts(main.ID) {
			if strings.Contains(p, "在等用户决定，只有用户能处理它") {
				return true
			}
		}
		return false
	})
	if n := onlyNote(t, st); n.State != store.NoteNeedsUser {
		t.Fatalf("小刺 moved a note waiting for the user: %+v", n)
	}
	waitFor(t, "main settled again", func() bool {
		mt, _ := st.GetTask(ctx, main.ID)
		return !mainBusy(mt)
	})
}

// failRT fails every turn without answering.
type failRT struct{ n int }

func (f *failRT) Name() string                           { return "claude-code" }
func (f *failRT) Detect(context.Context) (string, error) { return "test", nil }
func (f *failRT) Run(context.Context, agent.Spec, func(agent.Event)) error {
	f.n++
	return errors.New("CLI 崩了")
}

// Unanswered turns give their messages back a bounded number of times, then
// drop them with a note in the timeline instead of retrying forever.
func TestAssistantUnansweredTurns(t *testing.T) {
	supervisionDelay = 30 * time.Millisecond
	tri, _ := triage.New(triage.Config{})
	st, err := store.Open(filepath.Join(t.TempDir(), "hub.db"), tri)
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	m := New(st)
	defer m.Wait()
	m.Presets = []Preset{{Name: "xiaoci", Node: "mac", Workspace: "repo", Runtime: "claude-code"}}
	m.Assistant.Agent = "xiaoci"
	mac, err := node.New(node.Config{Name: "mac", DataDir: t.TempDir(), Workspaces: []node.Workspace{{Name: "repo", Path: t.TempDir()}}}, m, "/bin/true")
	if err != nil {
		t.Fatal(err)
	}
	rt := &failRT{}
	mac.RegisterRuntime(rt)
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	go mac.Serve(ctx)
	m.Attach(LocalLink{N: mac})

	main, err := m.Ask(ctx, "在吗")
	if err != nil {
		t.Fatal(err)
	}
	waitFor(t, "messages dropped after retries", func() bool {
		evs, _ := st.TaskEvents(ctx, main.ID, 0, 200)
		for _, e := range evs {
			if e.Type == "error" && strings.Contains(string(e.Payload), "连续几轮没能回答") {
				return true
			}
		}
		return false
	})
	mt, _ := st.GetTask(ctx, main.ID)
	if mainBusy(mt) || len(mt.Team.Inbox) != 0 || len(mt.Team.InFlightInbox) != 0 || mt.Team.Turns != 0 {
		t.Fatalf("main after giving up %+v", mt.Team)
	}
	if rt.n != 1+maxTurnRetries {
		t.Fatalf("turns tried %d, want %d", rt.n, 1+maxTurnRetries)
	}
}

func TestParseActions(t *testing.T) {
	// Real answers often go on after the block: it still counts.
	acts, found, err := parseActions("派活：\n```xiaoci\n[{\"op\":\"cancel\",\"note\":\"n1\"}]\n```\n等它回报后我再验收。")
	if err != nil || !found || len(acts) != 1 {
		t.Fatalf("block followed by text: %+v %v", acts, err)
	}
	if got := StripActions("派活：\n```xiaoci\n[]\n```\n等它回报。"); got != "派活：\n\n等它回报。" {
		t.Fatalf("strip keeps the text after the block: %q", got)
	}
	if _, found, _ := parseActions("inline ```xiaoci\n[]\n``` is not at a line start"); found {
		t.Fatal("block must start a line")
	}
	if _, found, _ := parseActions("没有代码块"); found {
		t.Fatal("no block")
	}
	acts, found, err = parseActions("x\n```xiaoci\n{\"actions\":[{\"op\":\"cancel\",\"note\":\"n1\"}]}\n```")
	if err != nil || !found || len(acts) != 1 || acts[0].Op != "cancel" {
		t.Fatalf("wrapped: %+v %v", acts, err)
	}
	if _, found, err := parseActions("```xiaoci\nnot json\n```"); !found || err == nil {
		t.Fatal("bad json must report")
	}
	if got := StripActions("回答\n```xiaoci\n[]\n```"); got != "回答" {
		t.Fatalf("strip %q", got)
	}
}

func TestAssistantFreshTopic(t *testing.T) {
	m, st, rt := assistantRig(t, func(agent.Spec) string { return "上一轮专属回复" })
	ctx := context.Background()
	first, err := m.Ask(ctx, "上一轮专属指令")
	if err != nil {
		t.Fatal(err)
	}
	waitFor(t, "settled", func() bool { cur, _ := m.Main(ctx); return CanStartTopic(cur) })
	prev, _ := m.Main(ctx)
	for _, mutate := range []func(*store.Task){
		func(v *store.Task) { v.Team.Awaiting = true },
		func(v *store.Task) { v.Team.Questions = map[string]string{"q": "?"} },
		func(v *store.Task) { v.PendingApprovals = 1 },
		func(v *store.Task) { v.Team.Signals = []string{"review"} },
		func(v *store.Task) { v.Team.Inbox = []string{"queued"} },
	} {
		v := prev
		tm := *prev.Team
		v.Team = &tm
		mutate(&v)
		if CanStartTopic(v) {
			t.Fatal("unsettled topic accepted")
		}
	}
	in := AssistantInput{Text: "另一个话题", Mode: "new_topic", MainID: first.ID}
	next, err := m.AssistantMessage(ctx, in)
	if err != nil {
		t.Fatal(err)
	}
	if next.ID == first.ID {
		t.Fatal("reused task")
	}
	if _, err := m.AssistantMessage(ctx, in); err == nil {
		t.Fatal("stale topic accepted")
	}
	waitFor(t, "second settled", func() bool { cur, _ := m.Main(ctx); return cur.ID == next.ID && CanStartTopic(cur) })
	prompt := promptsOf(t, rt, next.ID, 1)[0]
	if strings.Contains(prompt, "上一轮专属") || strings.Contains(prompt, "## 交接") || !strings.Contains(prompt, "另一个话题") {
		t.Fatal("wrong context")
	}
	old, _ := st.GetTask(ctx, first.ID)
	if !old.Team.Retired || old.Status != store.TaskDone {
		t.Fatal("previous topic not archived")
	}
	rows, err := st.AssistantTopics(ctx)
	if err != nil || len(rows) != 2 || rows[0].ID != next.ID || rows[1].ID != first.ID {
		t.Fatalf("%v %v", rows, err)
	}
}
