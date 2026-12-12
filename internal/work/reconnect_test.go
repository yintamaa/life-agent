package work

import (
	"context"
	"database/sql"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/gorilla/websocket"
	"github.com/yintamaa/life-agent/internal/agent"
	"github.com/yintamaa/life-agent/internal/node"
	"github.com/yintamaa/life-agent/internal/store"
)

func awaitInventory(t *testing.T, m *Manager, name string) {
	t.Helper()
	until := time.Now().Add(5 * time.Second)
	for time.Now().Before(until) {
		m.remoteMu.Lock()
		link, _ := m.link(name)
		remote, ok := link.(*remoteLink)
		ready := ok && remote.pendingSync == nil
		m.remoteMu.Unlock()
		if ready {
			return
		}
		time.Sleep(10 * time.Millisecond)
	}
	t.Fatal("node inventory timeout")
}

// Run an actual WebSocket client against the manager and stop just the link.
// The node and its durable outbox survive until the end of the test.
func connectProbe(t *testing.T, m *Manager, client *node.Client) func() {
	t.Helper()
	ctx, cancel := context.WithCancel(t.Context())
	done := make(chan struct{})
	go func() { defer close(done); _ = client.Run(ctx) }()
	t.Cleanup(func() { cancel(); <-done })
	awaitInventory(t, m, "remote")
	return func() { cancel(); <-done; waitOnline(t, m, "remote", false) }
}

func TestRemoteTeamCompletesOfflineOnce(t *testing.T) {
	m, leadRT := automationTest(t)
	ctx := t.Context()
	m.Wait()
	m.Presets[2] = Preset{Name: "worker", Node: "remote", Workspace: "repo", Runtime: "claude-code"}
	leadRT.reply = func(spec agent.Spec) string {
		if strings.Contains(spec.Prompt, "## 第 1 轮子任务") {
			return "summary"
		}
		return "```team-plan\n" + `{"subtasks":[{"agent":"worker","title":"read","instruction":"inspect"}]}` + "\n```"
	}
	server := httptest.NewServer(http.HandlerFunc(m.ServeNode))
	t.Cleanup(server.Close)
	dir := t.TempDir()
	n, err := node.New(node.Config{Name: "remote", DataDir: dir, Workspaces: []node.Workspace{{Name: "repo", Path: t.TempDir()}}}, nil, "/bin/true")
	if err != nil {
		t.Fatal(err)
	}
	release := make(chan struct{})
	rt := &scriptRT{reply: func(agent.Spec) string {
		select {
		case <-release:
		case <-ctx.Done():
		}
		return "offline-report"
	}}
	n.RegisterRuntime(rt)
	cl, err := node.NewClient(server.URL, "", n, dir)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { cl.Close() })
	disconnect := connectProbe(t, m, cl)
	roster, err := m.SaveTemplate(ctx, "", store.TemplateSpec{Kind: store.Roster, Name: "remote roster", Agent: "lead", Members: []string{"worker"}})
	if err != nil {
		t.Fatal(err)
	}
	tpl, err := m.SaveTemplate(ctx, "", store.TemplateSpec{Kind: store.Workflow, Name: "remote flow", Steps: []store.Step{{TeamID: roster.ID, Instruction: "review"}}})
	if err != nil {
		t.Fatal(err)
	}
	run, err := m.StartWorkflow(ctx, tpl.ID, "", "", "")
	if err != nil {
		t.Fatal(err)
	}
	leadID := run.Steps[0].TaskID
	lead := waitPhase(t, m.store, leadID, store.PhasePlanReady)
	if err := m.StartTeamPlan(ctx, leadID, lead.Team.PlanID); err != nil {
		t.Fatal(err)
	}
	children, err := m.store.ChildTasks(ctx, leadID)
	if err != nil || len(children) != 1 {
		t.Fatal(children, err)
	}
	id := children[0].ID
	waitStatus(t, m.store, id, store.TaskRunning)
	disconnect()
	// First reconnect while the turn is still running.
	disconnect = connectProbe(t, m, cl)
	if child, err := m.store.GetTask(ctx, id); err != nil || child.Status != store.TaskRunning {
		t.Fatal(child, err)
	}
	disconnect()
	// Queue more than one outbox page before the final result.
	for range 205 {
		if err := cl.SessionEvent(ctx, id, agent.Event{Type: agent.EvLog, Text: "progress", At: time.Now()}); err != nil {
			t.Fatal(err)
		}
	}
	close(release)
	db, err := sql.Open("sqlite", "file:"+filepath.Join(dir, "outbox.db")+"?mode=ro")
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	deadline := time.Now().Add(5 * time.Second)
	for {
		var count int
		if err := db.QueryRow(`SELECT COUNT(*) FROM outbox WHERE json_extract(frame,'$.event.text')=?`, node.StateIdle).Scan(&count); err != nil {
			t.Fatal(err)
		}
		if count == 1 {
			break
		}
		if time.Now().After(deadline) {
			t.Fatal("terminal receipt not queued")
		}
		time.Sleep(time.Millisecond * 10)
	}
	m.tickAutomation(ctx, time.Now())
	if current, err := m.store.WorkflowRun(ctx, run.ID); err != nil || current.State != store.RunRunning {
		t.Fatal(current, err)
	}
	disconnect = connectProbe(t, m, cl)
	child := waitStatus(t, m.store, id, store.TaskIdle)
	if child.Result != "offline-report" || child.Error != "" {
		t.Fatal(child)
	}
	waitPhase(t, m.store, leadID, store.PhaseDone)
	disconnect()
	connectProbe(t, m, cl)
	m.Wait()
	m.tickAutomation(ctx, time.Now())
	final, err := m.store.WorkflowRun(ctx, run.ID)
	if err != nil || final.State != store.RunDone || final.Steps[0].Output != "summary" {
		t.Fatal(final, err)
	}
	if got := rt.prompts(id); len(got) != 1 {
		t.Fatalf("remote calls %d", len(got))
	}
	if got := leadRT.prompts(leadID); len(got) != 2 || !strings.Contains(got[1], "offline-report") {
		t.Fatalf("lead calls %d", len(got))
	}
	events, err := m.store.TaskEvents(ctx, id, 0, 1000)
	if err != nil {
		t.Fatal(err)
	}
	counts := map[string]int{}
	for _, ev := range events {
		counts[ev.Type]++
	}
	if counts[agent.EvLog] != 205 || counts[agent.EvResult] != 1 || counts[node.EvState] != 2 {
		t.Fatal(counts)
	}
}

func TestRemoteDispatchAckLost(t *testing.T) {
	m, _ := automationTest(t)
	ctx := t.Context()
	ts := httptest.NewServer(http.HandlerFunc(m.ServeNode))
	defer ts.Close()
	connect := func(modern bool, stream string) (*websocket.Conn, int64) {
		t.Helper()
		c, _, err := websocket.DefaultDialer.Dial("ws"+strings.TrimPrefix(ts.URL, "http"), nil)
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { c.Close() })
		_ = c.SetReadDeadline(time.Now().Add(5 * time.Second))
		info := &node.Info{Name: "remote", Runtimes: []node.RuntimeInfo{{Name: "claude-code", Version: "fake"}}, Workspaces: []node.WorkspaceInfo{{Name: "repo"}}}
		if err := c.WriteJSON(node.Frame{Type: "hello", Node: "remote", Info: info, Recovery: modern, OutboxID: stream}); err != nil {
			t.Fatal(err)
		}
		var welcome node.Frame
		if err := c.ReadJSON(&welcome); err != nil || welcome.Type != "welcome" {
			t.Fatal(welcome, err)
		}
		return c, welcome.Acked
	}
	syncNow := func(c *websocket.Conn) {
		if err := c.WriteJSON(node.Frame{Type: "synced"}); err != nil {
			t.Fatal(err)
		}
		awaitInventory(t, m, "remote")
	}
	c, _ := connect(true, "original")
	syncNow(c)
	type created struct {
		task store.Task
		err  error
	}
	result := make(chan created, 1)
	go func() {
		task, err := m.Create(ctx, CreateReq{Node: "remote", Workspace: "repo", Runtime: "claude-code", Instruction: "once"})
		result <- created{task, err}
	}()
	var req node.Frame
	if err := c.ReadJSON(&req); err != nil || req.Method != "run_turn" {
		t.Fatal(req, err)
	}
	var turn node.TurnReq
	if err := json.Unmarshal(req.Params, &turn); err != nil {
		t.Fatal(err)
	}
	c.Close() // lose the RPC response, even though execution completed
	started := <-result
	if started.err != nil || started.task.ID != turn.TaskID || started.task.Status != store.TaskQueued {
		t.Fatal(started)
	}
	waitOnline(t, m, "remote", false)
	c, _ = connect(true, "original")
	for i, event := range []agent.Event{{Type: agent.EvResult, Text: "durable"}, {Type: node.EvState, Text: node.StateIdle}} {
		event.At = time.Now()
		if err := c.WriteJSON(node.Frame{Type: "event", Kind: "session_event", TaskID: turn.TaskID, Seq: int64(i + 1), Event: &event}); err != nil {
			t.Fatal(err)
		}
		var ack node.Frame
		if err := c.ReadJSON(&ack); err != nil || ack.Type != "ack" || ack.Seq != int64(i+1) {
			t.Fatal(ack, err)
		}
	}
	syncNow(c)
	if task, err := m.store.GetTask(ctx, turn.TaskID); err != nil || task.Status != store.TaskIdle || task.Error != "" || task.Result != "durable" {
		t.Fatal(task, err)
	}
	c.Close()
	waitOnline(t, m, "remote", false)
	for _, name := range []string{"remote", "other"} {
		if err := m.store.CreateTask(ctx, store.Task{ID: "lost-" + name, Node: name, Status: store.TaskWaiting}); err != nil {
			t.Fatal(err)
		}
	}
	if err := m.store.CreateApproval(ctx, store.Approval{ID: "pending", TaskID: "lost-remote", ExpiresAt: time.Now().Add(time.Hour)}); err != nil {
		t.Fatal(err)
	}
	c, cursor := connect(false, "original")
	if cursor != 2 {
		t.Fatal(cursor)
	}
	syncNow(c) // ignored without capability
	c.Close()
	waitOnline(t, m, "remote", false)
	if task, err := m.store.GetTask(ctx, "lost-remote"); err != nil || task.Status != store.TaskWaiting {
		t.Fatal(task, err)
	}
	c, cursor = connect(true, "new-install")
	if cursor != 0 {
		t.Fatal("new outbox inherited old cursor")
	}
	if err := m.store.CreateTask(ctx, store.Task{ID: "new", Node: "remote", Status: store.TaskQueued}); err != nil {
		t.Fatal(err)
	}
	syncNow(c)
	if task, err := m.store.GetTask(ctx, "lost-remote"); err != nil || task.Status != store.TaskFailed || task.PendingApprovals != 0 || task.Error == "" {
		t.Fatal(task, err)
	}
	for id, status := range map[string]string{"lost-other": store.TaskWaiting, "new": store.TaskQueued} {
		if task, err := m.store.GetTask(ctx, id); err != nil || task.Status != status {
			t.Fatal(task, err)
		}
	}
	c.Close()
	waitOnline(t, m, "remote", false)
}
