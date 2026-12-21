package node

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
	"time"
)

func TestOutsideHistoryRestart(t *testing.T) {
	s := fixture(t)
	ctx := context.Background()
	dir := t.TempDir()
	cfg := Config{DataDir: dir, Outside: OutsideConfig{AgyDir: t.TempDir(), ClaudeDir: s.claudeDir, CodexDir: s.codexDir}}
	newNode := func() *Node {
		n, err := New(cfg, nil, "/bin/true")
		if err != nil {
			t.Fatal(err)
		}
		n.outside.procs = s.procs
		n.outside.held = s.held
		return n
	}
	claudePath := func(id string) string { return filepath.Join(s.claudeDir, "projects", "-src-app", id+".jsonl") }
	line := func(id, source string) string {
		return `{"type":"user","sessionId":"` + id + `","cwd":"/src/app","entrypoint":"` + source + `","message":{"content":"before shutdown"}}` + "\n"
	}
	writeFile(t, claudePath(sidWork), line(sidWork, "cli")+`{"type":"assistant"`)
	writeFile(t, claudePath(sidSDK), line(sidSDK, "sdk-cli"))
	writeFile(t, claudePath(sidGone), line(sidGone, "cli"))
	n := newNode()
	before := n.outside.scan(ctx)
	if !reflect.DeepEqual(before, n.outside.scan(ctx)) {
		t.Fatal("unstable snapshot")
	}
	index := filepath.Join(dir, "outside-index.json")
	data, err := os.ReadFile(index)
	if err != nil || strings.Contains(string(data), "before shutdown") || strings.Contains(string(data), "make build") {
		t.Fatal("expected metadata only", err)
	}
	if st, err := os.Stat(index); err != nil || st.Mode().Perm()&0077 != 0 {
		t.Fatal("non-private index")
	}
	// Power loss removes live probes. No shutdown callback runs.
	s.procs = func(context.Context, []int) map[int]procInfo { return nil }
	s.held = func(context.Context, []string, int) (map[string]int, error) { return nil, nil }
	n = newNode()
	check := func(list []OutsideSession) {
		t.Helper()
		ids := map[string]bool{}
		for _, o := range list {
			if ids[o.ID] || o.State != OutsideStopped || o.PID != 0 || !o.TurnAt.IsZero() || o.Tool != "" {
				t.Fatal(o)
			}
			ids[o.ID] = true
		}
		if !ids["claude:"+sidWork] || !ids["claude:"+sidGone] || !ids["codex:"+tidLive] || ids["claude:"+sidSDK] || ids["codex:"+tidExec] {
			t.Fatal(ids)
		}
	}
	list := n.outside.scan(ctx)
	check(list)
	for _, o := range list {
		if o.SessionID == sidWork && o.Title != "app-1" {
			t.Fatal("lost live name", o)
		}
	}
	evs, err := n.OutsideEvents("claude:"+sidWork, 0)
	if err != nil || len(evs) != 1 || evs[0].Text != "before shutdown" {
		t.Fatal(evs, err)
	}
	evs, err = n.OutsideEvents("codex:"+tidLive, 0)
	if err != nil || len(evs) != 2 {
		t.Fatal(evs, err)
	}
	// Corrupt or missing index must not prevent native discovery.
	writeFile(t, index, `{"partial":`)
	n = newNode()
	check(n.outside.scan(ctx))
	req := TurnReq{Runtime: "claude-code", ForkFrom: sidWork}
	ws := Workspace{Path: "/src/app"}
	if err := n.validateFork(ctx, req, ws); err != nil {
		t.Fatal(err)
	}
	if err := os.Remove(claudePath(sidWork)); err != nil {
		t.Fatal(err)
	}
	if err := n.validateFork(ctx, req, ws); err == nil {
		t.Fatal("fork accepted deleted source")
	}
	n.outside.history.refreshed = time.Time{}
	n.outside.scan(ctx)
	if _, err := n.OutsideEvents("claude:"+sidWork, 0); err == nil {
		t.Fatal("removed file still listed")
	}
	cfg.Outside.LiveOnly = true
	if list := newNode().outside.scan(ctx); len(list) != 0 {
		t.Fatal(list)
	}
}

func TestOutsideHistoryTransitions(t *testing.T) {
	s := fixture(t)
	s.history = &outsideHistory{path: filepath.Join(t.TempDir(), "index.json")}
	held := s.held
	check := func(want string) {
		t.Helper()
		var states []string
		for _, o := range s.scan(context.Background()) {
			if o.ID == "codex:"+tidLive {
				states = append(states, o.State)
			}
		}
		if strings.Join(states, ",") != want {
			t.Fatal(states, want)
		}
	}
	check(OutsideWorking)
	s.held = func(context.Context, []string, int) (map[string]int, error) { return nil, nil }
	check(OutsideStopped)
	s.held = func(context.Context, []string, int) (map[string]int, error) {
		return nil, errors.New("probe unavailable")
	}
	check("")
	s.held = held
	check(OutsideWorking)
}
