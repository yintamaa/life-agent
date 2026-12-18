package work

import (
	"context"
	"net/http"
	"net/http/httptest"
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

// scriptRT answers each turn with reply(spec) and records every spec.
type scriptRT struct {
	reply func(spec agent.Spec) string
	mu    sync.Mutex
	specs []agent.Spec
}

func (s *scriptRT) Name() string                           { return "claude-code" }
func (s *scriptRT) Detect(context.Context) (string, error) { return "test", nil }
func (s *scriptRT) Run(_ context.Context, spec agent.Spec, emit func(agent.Event)) error {
	s.mu.Lock()
	s.specs = append(s.specs, spec)
	s.mu.Unlock()
	if spec.SessionID == "" {
		emit(agent.Event{Type: agent.EvSession, SessionID: "sess-" + spec.TaskID})
	}
	emit(agent.Event{Type: agent.EvResult, Text: s.reply(spec)})
	return nil
}

func (s *scriptRT) prompts(taskID string) []string {
	s.mu.Lock()
	defer s.mu.Unlock()
	var out []string
	for _, sp := range s.specs {
		if sp.TaskID == taskID {
			out = append(out, sp.Prompt)
		}
	}
	return out
}

func waitPhase(t *testing.T, st *store.Store, id, want string) store.Task {
	t.Helper()
	deadline := time.Now().Add(5 * time.Second)
	for {
		tk, err := st.GetTask(context.Background(), id)
		if err == nil && tk.Team != nil && tk.Team.Phase == want && !isBusy(tk.Status) {
			return tk
		}
		if time.Now().After(deadline) {
			t.Fatalf("task %s phase %+v status %q, want phase %q", id, tk.Team, tk.Status, want)
		}
		time.Sleep(20 * time.Millisecond)
	}
}

func isBusy(s string) bool {
	return s == store.TaskQueued || s == store.TaskRunning || s == store.TaskWaiting
}

const planTwo = "先调研了一下。\n```team-plan\n" +
	`{"summary":"hub 改接口，工作电脑改调用方","subtasks":[` +
	`{"agent":"dev","title":"改 hub 接口","instruction":"在 life-agent 里给 /api/tasks 加分页"},` +
	`{"agent":"client","title":"改调用方","instruction":"在 client 里适配分页"},` +
	`{"agent":"ghost","title":"离线机器","instruction":"这台机器不在线"}]}` + "\n```"

// A lead on the hub machine plans a round across a local node, a remote
// node (over the WebSocket link) and an offline node; after 开始 the round
// runs, and when everything settled the lead gets all results to summarize.
func TestTeamAcrossNodes(t *testing.T) {
	ctx := context.Background()
	tri, _ := triage.New(triage.Config{})
	st, err := store.Open(filepath.Join(t.TempDir(), "hub.db"), tri)
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	m := New(st)
	defer m.Wait()
	m.Presets = []Preset{
		{Name: "lead", Title: "主管", Node: "mac", Workspace: "repo", Runtime: "claude-code"},
		{Name: "dev", Title: "hub 开发", Node: "mac", Workspace: "repo", Runtime: "claude-code"},
		{Name: "client", Title: "client 开发", Node: "laptop", Workspace: "client", Runtime: "claude-code", Instructions: "公司代码"},
		{Name: "ghost", Title: "离线", Node: "ghost", Workspace: "x", Runtime: "claude-code"},
	}
	var nmu sync.Mutex
	var notices []Notice
	m.OnNotice = func(n Notice) { nmu.Lock(); notices = append(notices, n); nmu.Unlock() }

	leadRT := &scriptRT{reply: func(sp agent.Spec) string {
		switch {
		case strings.Contains(sp.Prompt, "第 1 轮子任务已全部结束"):
			return "汇总：hub 已加分页（分支 life-agent/x），client 已适配；离线机器那项没做。"
		default:
			return planTwo
		}
	}}
	subRT := &scriptRT{reply: func(sp agent.Spec) string { return "做完了：" + sp.TaskID }}
	_ = leadRT

	// mac: in-process node; lead and dev share it (different tasks).
	mac, err := node.New(node.Config{Name: "mac", DataDir: t.TempDir(), Workspaces: []node.Workspace{{Name: "repo", Path: t.TempDir()}}}, m, "/bin/true")
	if err != nil {
		t.Fatal(err)
	}
	macRT := &scriptRT{reply: func(sp agent.Spec) string {
		if strings.Contains(sp.Prompt, "你是 Agent 团队的主 Agent") || strings.Contains(sp.Prompt, "子任务已全部结束") {
			return leadRT.reply(sp)
		}
		return subRT.reply(sp)
	}}
	mac.RegisterRuntime(macRT)
	nctx, cancel := context.WithCancel(ctx)
	defer cancel()
	go mac.Serve(nctx)
	m.Attach(LocalLink{N: mac})

	// laptop: a remote node over the real WebSocket link.
	mux := http.NewServeMux()
	mux.HandleFunc("GET /api/node", m.ServeNode)
	ts := httptest.NewServer(mux)
	defer ts.Close()
	laptopDir := t.TempDir()
	laptop, err := node.New(node.Config{Name: "laptop", DataDir: laptopDir, Workspaces: []node.Workspace{{Name: "client", Path: t.TempDir()}}}, nil, "/bin/true")
	if err != nil {
		t.Fatal(err)
	}
	laptopRT := &scriptRT{reply: subRT.reply}
	laptop.RegisterRuntime(laptopRT)
	cl, err := node.NewClient(ts.URL, "", laptop, filepath.Join(laptopDir, "link"))
	if err != nil {
		t.Fatal(err)
	}
	defer cl.Close()
	go laptop.Serve(nctx)
	go cl.Run(nctx)
	waitOnline(t, m, "laptop", true)

	lead, err := m.Create(ctx, CreateReq{Team: true, Instruction: "给任务列表加分页，前后端一起改"})
	if err != nil {
		t.Fatal(err)
	}
	if lead.Agent != "lead" || lead.Team == nil || lead.Team.Role != store.TeamLead {
		t.Fatalf("lead %+v", lead)
	}
	brief := promptsOf(t, macRT, lead.ID, 1)[0]
	for _, want := range []string{"你是 Agent 团队的主 Agent", "`client`（client 开发）：机器 laptop", "当前不可用", "```team-plan", "就是你自己所在的环境"} {
		if !strings.Contains(brief, want) {
			t.Fatalf("lead brief missing %q:\n%s", want, brief)
		}
	}

	got := waitPhase(t, st, lead.ID, store.PhasePlanReady)
	if got.Team.Plan == nil || len(got.Team.Plan.Subtasks) != 3 || len(got.Team.Plan.Errors) != 0 {
		t.Fatalf("plan %+v", got.Team.Plan)
	}
	if kids, _ := st.ChildTasks(ctx, lead.ID); len(kids) != 0 {
		t.Fatal("nothing may run before 开始")
	}
	if err := m.StartTeam(ctx, lead.ID); err != nil {
		t.Fatal(err)
	}
	if err := m.StartTeam(ctx, lead.ID); err == nil {
		t.Fatal("a second 开始 must not dispatch the round again")
	}

	final := waitPhase(t, st, lead.ID, store.PhaseDone)
	if !strings.HasPrefix(final.Result, "汇总：") || final.Team.Round != 1 {
		t.Fatalf("lead after summary: %+v / %+v", final, final.Team)
	}
	kids, _ := st.ChildTasks(ctx, lead.ID)
	if len(kids) != 3 {
		t.Fatalf("children %+v", kids)
	}
	byAgent := map[string]store.Task{}
	for _, k := range kids {
		byAgent[k.Agent] = k
		if k.ParentID != lead.ID || k.Team == nil || k.Team.Role != store.TeamSub || k.Team.Round != 1 {
			t.Fatalf("child team fields %+v", k)
		}
	}
	if byAgent["dev"].Status != store.TaskIdle || byAgent["dev"].Node != "mac" {
		t.Fatalf("dev child %+v", byAgent["dev"])
	}
	if byAgent["client"].Status != store.TaskIdle || byAgent["client"].Node != "laptop" {
		t.Fatalf("client child %+v", byAgent["client"])
	}
	if g := byAgent["ghost"]; g.Status != store.TaskFailed || !strings.Contains(g.Error, "不在线") {
		t.Fatalf("offline child %+v", g)
	}
	// The remote subtask really ran on the laptop, with a self-contained team prompt.
	tp := laptopRT.prompts(byAgent["client"].ID)
	if len(tp) != 1 || !strings.Contains(tp[0], "团队任务「") || !strings.Contains(tp[0], "在 client 里适配分页") || !strings.Contains(tp[0], "## 你的设定\n公司代码") {
		t.Fatalf("laptop prompt %q", tp)
	}
	// The lead's second turn resumed its session and saw every result.
	lp := macRT.prompts(lead.ID)
	if len(lp) != 2 {
		t.Fatalf("lead turns %d", len(lp))
	}
	for _, want := range []string{"做完了：" + byAgent["dev"].ID, "做完了：" + byAgent["client"].ID, "状态：失败", "不在线", "最多还能再规划 2 轮"} {
		if !strings.Contains(lp[1], want) {
			t.Fatalf("summary prompt missing %q:\n%s", want, lp[1])
		}
	}
	macRT.mu.Lock()
	var resumed bool
	for _, sp := range macRT.specs {
		if sp.TaskID == lead.ID && sp.SessionID == "sess-"+lead.ID {
			resumed = true
		}
	}
	macRT.mu.Unlock()
	if !resumed {
		t.Fatal("summary turn must resume the lead's session")
	}
	nmu.Lock()
	var planNotice bool
	for _, n := range notices {
		if n.Kind == "team_plan" && n.TaskID == lead.ID {
			planNotice = true
		}
	}
	nmu.Unlock()
	if !planNotice {
		t.Fatal("plan_ready must notify devices")
	}
}

func TestTeamPlanFixAndAutoStart(t *testing.T) {
	ctx := context.Background()
	tri, _ := triage.New(triage.Config{})
	st, err := store.Open(filepath.Join(t.TempDir(), "hub.db"), tri)
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	m := New(st)
	defer m.Wait()
	m.Presets = []Preset{{Name: "dev", Node: "mac", Workspace: "repo", Runtime: "claude-code"}}
	m.Team = TeamConfig{MaxRounds: 2}
	var mu sync.Mutex
	leadTurns := 0
	rt := &scriptRT{reply: func(sp agent.Spec) string {
		isLead := strings.Contains(sp.Prompt, "你是 Agent 团队的主 Agent") || strings.Contains(sp.Prompt, "team-plan 有问题") || strings.Contains(sp.Prompt, "子任务已全部结束")
		if !isLead {
			return "子任务完成"
		}
		mu.Lock()
		leadTurns++
		n := leadTurns
		mu.Unlock()
		switch n {
		case 1: // unknown agent → hub sends it back
			return "```team-plan\n{\"subtasks\":[{\"agent\":\"nobody\",\"instruction\":\"x\"}]}\n```"
		case 2:
			return "```team-plan\n{\"subtasks\":[{\"agent\":\"dev\",\"instruction\":\"第一轮\"}]}\n```"
		case 3: // after round 1: plan round 2
			return "```team-plan\n{\"subtasks\":[{\"agent\":\"dev\",\"instruction\":\"第二轮\"}]}\n```"
		default:
			return "全部完成"
		}
	}}
	n, err := node.New(node.Config{Name: "mac", DataDir: t.TempDir(), Workspaces: []node.Workspace{{Name: "repo", Path: t.TempDir()}}}, m, "/bin/true")
	if err != nil {
		t.Fatal(err)
	}
	n.RegisterRuntime(rt)
	nctx, cancel := context.WithCancel(ctx)
	defer cancel()
	go n.Serve(nctx)
	m.Attach(LocalLink{N: n})

	lead, err := m.Create(ctx, CreateReq{Team: true, AutoStart: true, Agent: "dev", Instruction: "两轮完成"})
	if err != nil {
		t.Fatal(err)
	}
	final := waitPhase(t, st, lead.ID, store.PhaseDone)
	if final.Result != "全部完成" || final.Team.Round != 2 {
		t.Fatalf("final %+v %+v", final, final.Team)
	}
	lp := rt.prompts(lead.ID)
	if len(lp) != 4 || !strings.Contains(lp[1], `agent "nobody" 不存在`) || !strings.Contains(lp[3], "轮数已用完") {
		t.Fatalf("lead prompts %q", lp)
	}
	kids, _ := st.ChildTasks(ctx, lead.ID)
	if len(kids) != 2 || kids[0].Team.Round != 1 || kids[1].Team.Round != 2 {
		t.Fatalf("kids %+v", kids)
	}
}

func TestImplementLeadRequiresIsolatedOptIn(t *testing.T) {
	m := &Manager{Presets: []Preset{{Name: "design", ImplementLead: true}}}
	for _, tc := range []struct {
		name   string
		change func(*CreateReq)
		want   bool
	}{
		{"isolated", func(*CreateReq) {}, true},
		{"manual", func(r *CreateReq) { r.Automatic = false }, false},
		{"shared", func(r *CreateReq) { r.isolated = false }, false},
		{"readonly", func(r *CreateReq) { r.readOnly = true }, false},
		{"normal", func(r *CreateReq) { r.Agent = "other" }, false},
		{"no roster", func(r *CreateReq) { r.roster = nil }, false},
		{"conversation", func(r *CreateReq) { r.ConversationID = "sample" }, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			r := CreateReq{Agent: "design", Automatic: true, Team: true, roster: &store.Template{}, isolated: true}
			tc.change(&r)
			var b strings.Builder
			m.writeLeadBrief(context.Background(), &b, r)
			if strings.Contains(b.String(), "你负责实现") != tc.want || strings.Contains(b.String(), "你自己不修改文件") == tc.want {
				t.Fatal(b.String())
			}
		})
	}
}

func TestSingleReviewOnlyForAutomaticRoster(t *testing.T) {
	m := &Manager{Presets: []Preset{{Name: "design", SingleReview: true}}}
	r := CreateReq{Agent: "design", Automatic: true, roster: &store.Template{}}
	if m.leadRounds(r) != 1 {
		t.Fatal("review limit missing")
	}
	plan := &store.TeamPlan{Subtasks: []store.PlanItem{{Agent: "design", Instruction: "first"}, {Agent: "design", Instruction: "second"}}}
	if len(m.validatePlan(plan, []string{"design"}, store.Task{Agent: "design", Automatic: true})) == 0 {
		t.Fatal("duplicate reviews accepted")
	}
	r.Automatic = false
	if m.leadRounds(r) != m.Team.maxRounds() {
		t.Fatal("manual team limited")
	}
	r.Automatic = true
	r.roster = nil
	if m.leadRounds(r) != m.Team.maxRounds() {
		t.Fatal("other team limited")
	}
}
