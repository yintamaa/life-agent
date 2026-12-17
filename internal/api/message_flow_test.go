package api

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/yintamaa/life-agent/internal/agent"
	"github.com/yintamaa/life-agent/internal/model"
	"github.com/yintamaa/life-agent/internal/node"
	"github.com/yintamaa/life-agent/internal/store"
	"github.com/yintamaa/life-agent/internal/work"
)

type flowRuntime struct{ turns atomic.Int32 }

func (*flowRuntime) Name() string                           { return "claude-code" }
func (*flowRuntime) Detect(context.Context) (string, error) { return "test", nil }
func (f *flowRuntime) Run(_ context.Context, sp agent.Spec, emit func(agent.Event)) error {
	f.turns.Add(1)
	var answer string
	switch {
	case sp.SessionID != "":
		if !strings.Contains(sp.Prompt, "verified") {
			return fmt.Errorf("missing child result")
		}
		answer = "analysis\n```reply\n草稿\n```"
	case strings.Contains(sp.Prompt, "当前步骤：check issue"):
		if strings.Contains(sp.Prompt, "unrelated") || !strings.Contains(sp.Prompt, "P0 details") {
			return fmt.Errorf("wrong message context")
		}
		answer = "```team-plan\n" + `{"subtasks":[{"agent":"dev","instruction":"verify"}]}` + "\n```"
	default:
		answer = "verified"
	}
	emit(agent.Event{Type: agent.EvSession, SessionID: "session-" + sp.TaskID})
	emit(agent.Event{Type: agent.EvResult, Text: answer})
	return nil
}

type capturedReply struct {
	*fakeConn
	target, body, quoted string
}

func (c *capturedReply) Reply(ctx context.Context, target, id, body string) error {
	c.quoted = id
	return c.Send(ctx, target, body)
}

func (c *capturedReply) Send(ctx context.Context, target, body string) error {
	c.target, c.body = target, body
	return c.fakeConn.Send(ctx, target, body)
}

// Exercise the real HTTP handlers, SQLite ingest, scheduler, local node,
// team fan-out and summary. No model or external IM service is contacted.
func TestMessageToTeamToReply(t *testing.T) {
	srv, db, fc := setup(t)
	m := work.New(db)
	srv.Work = m
	ctx := t.Context()
	m.Presets = []work.Preset{
		{Name: "lead", Node: "local", Workspace: "test", Runtime: "claude-code"},
		{Name: "dev", Node: "local", Workspace: "test", Runtime: "claude-code"},
	}
	n, err := node.New(node.Config{Name: "local", DataDir: t.TempDir(), Workspaces: []node.Workspace{{Name: "test", Path: t.TempDir()}}}, m, "/bin/true")
	if err != nil {
		t.Fatal(err)
	}
	rt := &flowRuntime{}
	n.RegisterRuntime(rt)
	m.Attach(work.LocalLink{N: n})
	defer m.Wait()
	h := srv.Handler()
	call := func(verb, path, body string, want int, out any) {
		t.Helper()
		w := do(h, verb, "/api/"+path, body, nil)
		if w.Code != want {
			t.Fatalf("%s %s %d: %s", verb, path, w.Code, w.Body)
		}
		if out != nil {
			if err := json.Unmarshal(w.Body.Bytes(), out); err != nil {
				t.Fatal(err)
			}
		}
	}
	wait := func(ok func() bool) {
		t.Helper()
		deadline := time.Now().Add(5 * time.Second)
		for !ok() {
			if time.Now().After(deadline) {
				t.Fatalf("timed out after %d turns", rt.turns.Load())
			}
			time.Sleep(10 * time.Millisecond)
		}
	}
	var team, flow store.Template
	call("POST", "templates", `{"name":"pair","kind":"team","agent":"lead","members":["dev"]}`, 200, &team)
	call("POST", "templates", `{"name":"bad","kind":"workflow","steps":[{"team_id":"missing","instruction":"test"}]}`, 400, nil)
	call("POST", "templates", fmt.Sprintf(`{"name":"incident","kind":"workflow","draft_reply":true,"steps":[{"team_id":%q,"instruction":"check issue"}]}`, team.ID), 200, &flow)
	call("DELETE", "templates/"+team.ID, "", 400, nil)
	call("POST", "message-rules", fmt.Sprintf(`{"conversation_id":"x:c","template_id":%q,"keyword":"P0","auto_start":true}`, flow.ID), 400, nil)
	ruleBody := fmt.Sprintf(`{"conversation_id":"x:c","template_id":%q,"keyword":"P0"}`, flow.ID)
	var rule store.MessageRule
	call("POST", "message-rules", ruleBody, 200, &rule)
	call("POST", "message-rules", ruleBody, 400, nil)
	incoming := []model.Message{
		{ID: "x:2", Source: "x", ConversationID: "x:c", Text: "unrelated", SentAt: time.Now()},
		{ID: "x:3", Source: "x", ConversationID: "x:c", Text: "P0 details", SentAt: time.Now()},
	}
	for range 2 {
		if err := db.IngestMessages(ctx, incoming); err != nil {
			t.Fatal(err)
		}
	}
	checkInbox := func(want int) {
		t.Helper()
		var counts map[string]int
		call("GET", "workflow-inbox", "", 200, &counts)
		if counts["x:c"] != want || len(counts) != want {
			t.Fatal(counts, want)
		}
	}
	checkInbox(1)
	var runs []store.WorkflowRun
	call("GET", "workflow-runs?conversation_id=x%3Aother", "", 200, &runs)
	if len(runs) != 0 {
		t.Fatal("leaked unrelated runs")
	}
	call("GET", "workflow-runs?conversation_id=x%3Ac", "", 200, &runs)
	if len(runs) != 1 || runs[0].State != store.RunWaiting || rt.turns.Load() != 0 {
		t.Fatal(runs)
	}
	call("DELETE", "message-rules/"+rule.ID, "", 204, nil)
	call("DELETE", "templates/"+flow.ID, "", 204, nil)
	call("DELETE", "templates/"+team.ID, "", 204, nil)
	path := "workflow-runs/" + runs[0].ID
	var run store.WorkflowRun
	call("POST", path+"/confirm", `{"revision":1}`, 200, &run)
	call("POST", path+"/confirm", `{"revision":1}`, 400, nil)
	lead := run.Steps[0].TaskID
	phase := func(want string) func() bool {
		return func() bool {
			task, err := db.GetTask(ctx, lead)
			return err == nil && task.Team != nil && task.Team.Phase == want && task.Team.Name == "pair"
		}
	}
	wait(phase(store.PhasePlanReady))
	checkInbox(1)
	if rt.turns.Load() != 1 {
		t.Fatal("dispatched without confirmation")
	}
	task, err := db.GetTask(ctx, lead)
	if err != nil || task.Team.PlanID == "" {
		t.Fatal(task, err)
	}
	call("POST", "tasks/"+lead+"/team/start", "{}", 409, nil)
	call("POST", "tasks/"+lead+"/team/start?plan=wrong", "{}", 409, nil)
	call("POST", "tasks/"+lead+"/team/start?plan="+task.Team.PlanID, "{}", 204, nil)
	wait(phase(store.PhaseDone))
	bg, cancel := context.WithCancel(ctx)
	done := make(chan struct{})
	go func() { defer close(done); m.RunAutomation(bg) }()
	defer func() { cancel(); <-done }()
	wait(func() bool {
		run, err = db.WorkflowRun(ctx, runs[0].ID)
		return err == nil && run.State == store.RunDraft
	})
	if rt.turns.Load() != 3 || run.Reply != "草稿" || fc.sends.Load() != 0 {
		t.Fatal(run)
	}
	checkInbox(1)
	reply := path + "/reply"
	body := fmt.Sprintf(`{"revision":%d,"text":"已核实"}`, run.Revision)
	call("POST", reply, `{"revision":1,"text":"old"}`, 400, nil)
	call("POST", reply, strings.TrimSuffix(body, "}")+`,"conversation_id":"x:other"}`, 400, nil)
	srv.Connectors["x"] = &restrictedConn{fc}
	call("POST", reply, body, 501, nil)
	if fc.sends.Load() != 0 {
		t.Fatal("early send")
	}
	capture := &capturedReply{fakeConn: fc}
	srv.Connectors["x"] = capture
	var wg sync.WaitGroup
	var sent atomic.Int32
	for range 8 {
		wg.Go(func() {
			if w := do(h, "POST", "/api/"+reply, body, nil); w.Code == 200 {
				sent.Add(1)
			} else if w.Code != 400 {
				t.Errorf("%d %s", w.Code, w.Body)
			}
		})
	}
	wg.Wait()
	if sent.Load() != 1 || fc.sends.Load() != 1 || capture.target != "c" || capture.quoted != "3" || capture.body != "已核实" {
		t.Fatal(sent.Load(), fc.sends.Load(), capture.target, capture.body)
	}
	checkInbox(0)
	call("GET", path, "", 200, &run)
	if run.State != store.RunSent || run.Reply != "已核实" {
		t.Fatal(run)
	}
}

func TestWorkflowSendErrorRequiresVerification(t *testing.T) {
	srv, db, fc := setup(t)
	fc.fail = true
	srv.Work = work.New(db)
	r := store.WorkflowRun{ID: "draft", State: store.RunDraft, DraftReply: true, Reply: "text", ConversationID: "x:c"}
	if err := db.SaveRun(t.Context(), &r); err != nil {
		t.Fatal(err)
	}
	h := srv.Handler()
	send := func(revision int, want int) {
		t.Helper()
		w := do(h, "POST", "/api/workflow-runs/draft/reply", fmt.Sprintf(`{"revision":%d,"text":"approved"}`, revision), nil)
		if w.Code != want {
			t.Fatal(w.Code, w.Body)
		}
	}
	send(r.Revision, 502)
	current, err := db.WorkflowRun(t.Context(), r.ID)
	if err != nil || current.State != store.RunUncertain || current.Error == "" || current.Reply != "approved" {
		t.Fatal(current, err)
	}
	send(current.Revision, 400)
	if fc.sends.Load() != 1 {
		t.Fatal(fc.sends.Load())
	}
}

type keyedReply struct {
	*capturedReply
	key string
}

func (c *keyedReply) SendOnce(ctx context.Context, chat, quote, body, key string) error {
	c.key = key
	return c.Reply(ctx, chat, quote, body)
}

func TestKeyedPersonalReply(t *testing.T) {
	srv, db, fc := setup(t)
	srv.Work = work.New(db)
	out := &keyedReply{capturedReply: &capturedReply{fakeConn: fc}}
	srv.Connectors["x"] = out
	h := srv.Handler()
	for range 2 {
		w := do(h, "POST", "/api/conversations/x:c/send", `{"text":"manual","reply_to":"x:1"}`, map[string]string{"Idempotency-Key": "key"})
		if w.Code != 204 || out.key != "x:c|key" || out.quoted != "1" || fc.sends.Load() != 1 {
			t.Fatal(w.Code, out.key, out.quoted, fc.sends.Load())
		}
	}
	run := store.WorkflowRun{ID: "owner-test", ConversationID: "x:c", State: store.RunDraft, Trigger: &store.MessageTrigger{MessageID: "x:1", Owner: true}}
	if err := db.SaveRun(t.Context(), &run); err != nil {
		t.Fatal(err)
	}
	w := do(h, "POST", "/api/workflow-runs/owner-test/reply", `{"revision":1,"text":"confirmed"}`, nil)
	if w.Code != 200 || out.key != "workflow/owner-test" || out.quoted != "1" || out.body != "confirmed" || out.target != "c" || fc.sends.Load() != 2 {
		t.Fatal(w.Code, out.key, out.quoted, out.body, out.target, fc.sends.Load())
	}
}
