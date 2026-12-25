package node

import (
	"context"
	"encoding/json"
	"errors"
	"reflect"
	"strings"
	"testing"
	"testing/synctest"
	"time"

	"github.com/yintamaa/life-agent/pkg/agent"
	"github.com/yintamaa/life-agent/pkg/nodeupdate"
	"github.com/yintamaa/life-agent/pkg/scheduler"
)

func testFleet(t *testing.T) *Fleet {
	t.Helper()
	dir := t.TempDir()
	n, err := New(Config{Name: "test", DataDir: dir}, nil, "")
	if err != nil {
		t.Fatal(err)
	}
	c, err := NewClient("local", "", n, dir)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { c.Close() })
	f := &Fleet{client: c, jobs: map[string]*assignment{}, approvals: map[string]*assignment{},
		acp: map[string]*generation{}, background: scheduler.NewPool(1), foreground: scheduler.NewPool(1)}
	f.current = &generation{fleet: f}
	return f
}

func TestLiveConfigAndWire(t *testing.T) {
	before := Config{Workspaces: []Workspace{{Name: "repo", LocalTools: map[string]string{"codex": "project"}}},
		Outside: OutsideConfig{LocalOnly: true}, Approval: Policy{AutoAllowBash: []string{}}}
	before.T3.disabled = true
	after := before
	after.Approval.Timeout = 5 * time.Minute
	after.MaxConcurrent = 2
	after.Outside.Control, after.Outside.LiveOnly, after.Outside.Disabled = true, true, true
	for _, cfg := range runtimes(&after) {
		cfg.Path, cfg.Model = "program", "model"
	}
	if err := LiveConfig(before, after); err != nil {
		t.Fatal(err)
	}
	for _, change := range []func(*Config){
		func(c *Config) { c.Approval.AutoAllowBash = nil },
		func(c *Config) { c.MaxConcurrent = -1 },
		func(c *Config) { c.Approval.Timeout = -1 },
		func(c *Config) { c.Outside.LocalOnly = false },
		func(c *Config) { c.Outside.AgyACPWorkspaces = []string{"/other"} },
		func(c *Config) { c.Codex.Enabled = true },
		func(c *Config) { c.T3.Provider = "other" },
		func(c *Config) { c.T3.disabled = false },
		func(c *Config) { c.DataDir = "elsewhere" },
		func(c *Config) { c.Workspaces = nil },
		func(c *Config) { c.ProjectFolders.Disabled = true },
		func(c *Config) { c.ProjectFolders.Roots = []string{"/elsewhere"} },
		func(c *Config) { c.pairBase = "elsewhere" },
	} {
		candidate := after
		change(&candidate)
		if LiveConfig(before, candidate) == nil {
			t.Errorf("accepted a change outside the allowlist: %+v", candidate)
		}
	}
	raw, err := json.Marshal(initialConfig(after, true))
	if err != nil {
		t.Fatal(err)
	}
	var req ExecutorInit
	if err := json.Unmarshal(raw, &req); err != nil {
		t.Fatal(err)
	}
	if !req.Local || req.Config.Workspaces[0].LocalTools != nil {
		t.Fatal("public fields must not carry local grants")
	}
	cfg := req.config()
	if !reflect.DeepEqual(cfg, after) {
		t.Fatalf("altered config, disabled tools or project grants: %+v", cfg)
	}
	after.ProjectFolders.Roots = []string{"/example"}
	paired := after.ForPairedHub("second")
	raw, err = json.Marshal(initialConfig(paired, false))
	if err != nil {
		t.Fatal(err)
	}
	var remote ExecutorInit
	if err := json.Unmarshal(raw, &remote); err != nil {
		t.Fatal(err)
	}
	if remote.Local || remote.PairBase == "" || remote.Config.pairBase != "" ||
		remote.config().Workspaces[0].LocalTools != nil || !reflect.DeepEqual(remote.config(), paired) ||
		after.Workspaces[0].LocalTools["codex"] != "project" {
		t.Fatal("paired worker lost project scope or inherited local pins")
	}
}

func TestFleetOwnsTurnsApprovalsAndACPAcrossVersions(t *testing.T) {
	f := testFleet(t)
	old, next := f.current, &generation{fleet: f}
	one, now, err := f.admit(old, TurnReq{TaskID: "first", Runtime: "agy", SessionID: "same"})
	if err != nil || !now {
		t.Fatal(now, err)
	}
	f.current = next
	if err := next.ACP(ACPReservation{Session: "same"}, nil); err == nil {
		t.Fatal("an older assignment must exclude a new ACP connection")
	}
	if _, _, err := f.admit(next, TurnReq{TaskID: "first"}); err == nil {
		t.Fatal("duplicate across versions")
	}
	if _, now, err := f.admit(next, TurnReq{TaskID: "main", Main: true}); err != nil || !now {
		t.Fatal("lost the separate foreground slot", err)
	}
	two, now, err := f.admit(next, TurnReq{TaskID: "next", ForkFrom: "source"})
	if err != nil || now {
		t.Fatal(now, err)
	}
	if err := old.Report(Frame{Type: "event", TaskID: "first", Approval: &ApprovalReq{ID: "ask", TaskID: "first"}}, nil); err != nil {
		t.Fatal(err)
	}
	for method, params := range map[string]any{
		"cancel": CancelParams{TaskID: "first"}, "local_steer": LocalRequest{TaskID: "first"},
		"local_ticket": LocalRequest{TaskID: "first"}, "decide": DecideParams{ID: "ask"},
	} {
		raw, _ := json.Marshal(params)
		if got, err := f.route(Frame{Method: method, Params: raw}); err != nil || got != old {
			t.Fatal("lost owner for", method, err)
		}
	}
	f.revokeForks()
	f.release("first", one)
	if err := next.Wait(SlotRequest{ID: "next", Token: two.token}, nil); err == nil || !strings.Contains(err.Error(), "来源") {
		t.Fatal("fork used stale discovery policy", err)
	}
	if len(f.approvals) != 0 || next.ACP(ACPReservation{Session: "same"}, nil) != nil {
		t.Fatal("stale approval or ACP reservation")
	}
	if _, _, err := f.admit(next, TurnReq{TaskID: "again", Runtime: "agy", SessionID: "same"}); err == nil {
		t.Fatal("concurrent ACP and execution")
	}
}

func TestFleetRetriesTerminalReceiptWithoutReplaying(t *testing.T) {
	f := testFleet(t)
	g := f.current
	if _, _, err := f.admit(g, TurnReq{TaskID: "task"}); err != nil {
		t.Fatal(err)
	}
	db := f.client.db
	if _, err := db.Exec("CREATE TRIGGER busy BEFORE INSERT ON outbox BEGIN SELECT RAISE(FAIL,'busy'); END"); err != nil {
		t.Fatal(err)
	}
	end := Frame{Type: "event", Kind: "session_event", TaskID: "task", Event: &agent.Event{Type: EvState, Text: StateIdle}}
	if g.Report(end, nil) == nil || len(f.inventory()) != 1 {
		t.Fatal("lost turn before outbox commit")
	}
	if _, err := db.Exec("DROP TRIGGER busy"); err != nil {
		t.Fatal(err)
	}
	f.lost(g)
	f.retryReceipts()
	f.retryReceipts()
	var count int
	var raw string
	if err := db.QueryRowContext(context.Background(), "SELECT count(*),frame FROM outbox").Scan(&count, &raw); err != nil || count != 1 || !strings.Contains(raw, StateIdle) || len(f.inventory()) != 0 {
		t.Fatal("expected one durable success", err, count, raw)
	}
	if _, now, err := f.admit(g, TurnReq{TaskID: "task"}); err != nil || !now {
		t.Fatal("slot not returned", err)
	}
	f.lost(g)
	if err := db.QueryRow("SELECT frame FROM outbox ORDER BY seq DESC LIMIT 1").Scan(&raw); err != nil || !strings.Contains(raw, StateFailed) || len(f.inventory()) != 0 {
		t.Fatal("unexpected exit must fail without replay", err, raw)
	}
}

func TestOriginalWindowHandover(t *testing.T) {
	owner := &generation{cfg: Config{Outside: OutsideConfig{Control: true}}}
	disabled := Config{Outside: OutsideConfig{Disabled: true}}
	busy := WindowState{Joined: true, Busy: true}
	if canMoveWindows(owner, owner.cfg, busy) != nil {
		t.Fatal("code update can leave the old owner in place")
	}
	if !errors.Is(canMoveWindows(owner, disabled, busy), nodeupdate.ErrInUse) {
		t.Fatal("cannot drop an unanswered native prompt")
	}
	if canMoveWindows(owner, disabled, WindowState{Joined: true}) != nil {
		t.Fatal("explicit revocation must close idle connections")
	}
	narrow := owner.cfg
	narrow.Outside.LiveOnly = true
	if !errors.Is(canMoveWindows(owner, narrow, WindowState{Joined: true}), nodeupdate.ErrInUse) {
		t.Fatal("history-only change must wait for detach")
	}
}

// Model the phone sending a reconnect as soon as status shows the previous
// owner retired, while process discovery on the new executor is still busy.
func TestHandoverWaitsForFirstOutsideSnapshot(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		ctx, cancel := context.WithCancel(context.Background())
		defer cancel()
		parent := &returnPipe{firstScan: make(chan struct{})}
		client := &Client{node: &Node{}}
		worker := executor{parent: parent, client: client, ctx: ctx}
		done := make(chan error, 1)
		go func() {
			done <- worker.Invoke(ExecutorCall{Frame: Frame{Method: "outside_events", Params: json.RawMessage(`{}`)}}, new(ExecutorResult))
		}()
		synctest.Wait()
		select {
		case <-done:
			t.Fatal("outside operations raced initial discovery")
		default:
		}
		// Non-window requests are handled immediately, including refusals.
		if err := worker.Invoke(ExecutorCall{Frame: Frame{Method: "local_ticket"}}, new(ExecutorResult)); err == nil {
			t.Fatal("remote access to a local input ticket")
		}
		close(parent.firstScan)
		synctest.Wait()
		select {
		case <-done:
		default:
			t.Fatal("request did not resume after discovery")
		}
	})
}
