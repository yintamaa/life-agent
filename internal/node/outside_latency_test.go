package node

import (
	"context"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/yintamaa/life-agent/pkg/localproc"
)

func outsideControlFixture(t *testing.T) *Node {
	t.Helper()
	source := fixture(t)
	worker := &Node{}
	scanner := &worker.outside
	scanner.claudeDir, scanner.codexDir = source.claudeDir, source.codexDir
	scanner.procs, scanner.held = source.procs, source.held
	scanner.control = true
	scanner.scan(t.Context())
	return worker
}

func TestOutsideReadsDuringScan(t *testing.T) {
	worker := outsideControlFixture(t)
	scanner := &worker.outside
	id := "codex:" + tidLive
	started, release, done := make(chan struct{}), make(chan struct{}), make(chan struct{})
	scanner.held = func(ctx context.Context, paths []string, pid int) (map[string]int, error) {
		if pid == 0 {
			close(started)
			select {
			case <-release:
			case <-ctx.Done():
			}
			return nil, nil
		}
		if pid != 123 || len(paths) != 1 || filepath.Base(paths[0]) != tidLive+".lock" {
			t.Errorf("wrong probe %v for pid %d", paths, pid)
			return nil, nil
		}
		return map[string]int{tidLive + ".lock": pid}, nil
	}
	go func() {
		defer close(done)
		scanner.scan(t.Context())
	}()
	defer func() {
		close(release)
		<-done
		if _, exists := scanner.files[id]; exists || scanner.joined[id] == nil {
			t.Error("expected updated discovery and a preserved concurrent connection")
		}
	}()
	select {
	case <-started:
	case <-time.After(3 * time.Second):
		t.Fatal("discovery never reached the lock probe")
	}
	read := make(chan error, 1)
	go func() {
		events, err := worker.OutsideEvents(id, 0)
		if err != nil || len(events) == 0 {
			read <- errors.New("published history missing during scan")
			return
		}
		attach := ControlRequest{ID: id, Action: "attach"}
		if len(scanner.controlSessions(t.Context(), attach)) != 1 {
			read <- errors.New("targeted check failed during scan")
			return
		}
		joined := &joinedSession{lease: "new", cx: &codexClient{}, stop: func() { t.Error("stale scan closed a new connection") }}
		scanner.mu.Lock()
		scanner.joined = map[string]*joinedSession{id: joined}
		scanner.mu.Unlock()
		if _, err := worker.NativeView(t.Context(), NativeQuery{ID: id, Lease: joined.lease}); err != nil {
			read <- err
			return
		}
		if _, err := worker.NativeView(t.Context(), NativeQuery{ID: id, Lease: "old", Effort: true}); err == nil {
			read <- errors.New("expired lease accepted")
			return
		}
		if len(scanner.controlSessions(t.Context(), ControlRequest{ID: id, Action: "thread_effort", Lease: joined.lease})) != 1 {
			read <- errors.New("settings check waited for unrelated discovery")
			return
		}
		read <- nil
	}()
	select {
	case err := <-read:
		if err != nil {
			t.Fatal(err)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("foreground requests blocked behind discovery")
	}
}

func TestOutsideCodexTargetValidation(t *testing.T) {
	worker := outsideControlFixture(t)
	scanner := &worker.outside
	request := ControlRequest{ID: "codex:" + tidLive, Action: "turn_effort", Lease: "live"}
	scanner.joined = map[string]*joinedSession{request.ID: {lease: request.Lease}}
	file := scanner.files[request.ID]
	lock := filepath.Base(file.writer.lock)
	check := func() []OutsideSession { return scanner.controlSessions(t.Context(), request) }
	original := scanner.held
	for _, failure := range []struct {
		name string
		pid  int
		err  error
	}{
		{"closed", 0, nil}, {"replaced", 456, nil}, {"unknown", 123, context.DeadlineExceeded},
	} {
		scanner.held = func(context.Context, []string, int) (map[string]int, error) {
			return map[string]int{lock: failure.pid}, failure.err
		}
		if len(check()) != 0 {
			t.Fatal("accepted writer", failure.name)
		}
	}
	scanner.held = original
	request.Lease = "expired"
	scanner.wake = make(chan struct{}, 1)
	if err := worker.ControlOutside(t.Context(), request); err == nil || !strings.Contains(err.Error(), "连接已失效") || len(scanner.wake) != 0 {
		t.Fatal("expired connection should be rejected without discovery", err)
	}
	request.Lease = "live"
	contents, err := os.ReadFile(file.path)
	if err != nil {
		t.Fatal(err)
	}
	writeFile(t, file.path, string(contents)+`{"type":"event_msg","payload":{"type":"exec_approval_request"}}`+"\n")
	if list := check(); len(list) != 1 || list[0].State != OutsideNeeds {
		t.Fatal("missed an approval after the previous scan")
	}
	if file.writer.sum.approval {
		t.Fatal("targeted read mutated the published summary")
	}
	writeFile(t, file.path, strings.Replace(string(contents), tidLive, tidDone, 1))
	if len(check()) != 0 {
		t.Fatal("accepted a replaced transcript")
	}
	writeFile(t, file.path, string(contents))
	if len(check()) != 1 {
		t.Fatal("valid target did not recover")
	}
	other := []OutsideSession{{ID: request.ID, Runtime: "codex", writerPID: 456, Control: controlFor("app-server")}}
	scanner.joined[request.ID] = &joinedSession{pid: 123, channel: "app-server", lease: request.Lease}
	if scanner.bindConnections(other)[request.ID] || other[0].Control.Lease != "" {
		t.Fatal("old connection followed a different writer")
	}
}

func TestOutsideWriterProbe(t *testing.T) {
	if _, err := exec.LookPath("lsof"); err != nil {
		t.Skip("requires lsof")
	}
	lock := filepath.Join(t.TempDir(), tidLive+".lock")
	writer, err := os.Create(lock)
	if err != nil {
		t.Fatal(err)
	}
	for _, pid := range []int{0, os.Getpid()} {
		holders, err := localproc.FileOwners(t.Context(), []string{lock}, pid)
		if err != nil || holders[filepath.Base(lock)] != os.Getpid() {
			writer.Close()
			t.Fatalf("missing live writer for pid %d: %v %v", pid, err, holders)
		}
	}
	if err := writer.Close(); err != nil {
		t.Fatal(err)
	}
	if holders, _ := localproc.FileOwners(t.Context(), []string{lock}, os.Getpid()); len(holders) != 0 {
		t.Fatal("writer survived closing its lock")
	}
}

type outsideLatencyHub struct {
	recHub
	reports chan OutsideSession
}

func (hub *outsideLatencyHub) OutsideSessions(ctx context.Context, _ string, sessions []OutsideSession) error {
	for _, session := range sessions {
		if session.ID == "codex:"+tidLive {
			select {
			case hub.reports <- session:
			case <-ctx.Done():
				return ctx.Err()
			}
		}
	}
	return nil
}

func TestOutsideCodexDuringDiscovery(t *testing.T) {
	path, wire := codexProtocolServer(t)
	worker := outsideControlFixture(t)
	hub := &outsideLatencyHub{reports: make(chan OutsideSession, 2)}
	worker.hub = hub
	scanner := &worker.outside
	if err := os.MkdirAll(filepath.Dir(scanner.codexSocket()), 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(path, scanner.codexSocket()); err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(t.Context(), 4*time.Second)
	scanner.wake = make(chan struct{}, 1)
	started, done := make(chan struct{}), make(chan struct{})
	original := scanner.held
	scans := 0
	scanner.held = func(ctx context.Context, paths []string, pid int) (map[string]int, error) {
		if pid == 0 {
			scans++
			if scans == 2 {
				close(started)
				<-ctx.Done()
				return nil, ctx.Err()
			}
		}
		return original(ctx, paths, pid)
	}
	go func() {
		defer close(done)
		worker.WatchOutside(ctx)
	}()
	defer func() {
		cancel()
		<-done
		if scanner.attached != nil || len(scanner.joined) != 0 {
			t.Error("watch shutdown left a connection")
		}
	}()
	report := func() OutsideSession {
		t.Helper()
		select {
		case session := <-hub.reports:
			return session
		case <-ctx.Done():
			t.Fatal("timed out waiting for session report")
			return OutsideSession{}
		}
	}
	before := report()
	if before.Control == nil || before.Control.Lease != "" {
		t.Fatal("expected available socket without subscription")
	}
	scanner.notify()
	select {
	case <-started:
	case <-ctx.Done():
		t.Fatal("second scan not started")
	}
	request := ControlRequest{ID: before.ID, Channel: "app-server", Action: "attach"}
	if err := worker.ControlOutside(ctx, request); err != nil {
		t.Fatal(err)
	}
	current := report()
	if current.Control == nil || current.Control.Lease == "" || before.Control.Lease != "" {
		t.Fatal("attachment must publish a new snapshot during discovery")
	}
	request.Lease, request.State, request.TurnAt = current.Control.Lease, current.State, current.TurnAt
	request.Action, request.Model, request.PreviousEffort, request.Effort = "thread_effort", "example", "low", "high"
	if err := worker.ControlOutside(ctx, request); err != nil {
		t.Fatal(err)
	}
	view, err := worker.NativeView(ctx, NativeQuery{ID: request.ID, Lease: request.Lease, Effort: true})
	if err != nil || view.Reasoning == nil || view.Reasoning.Thread != "high" || len(scanner.wake) != 0 {
		t.Fatal("settings did not round-trip independently of discovery", err)
	}
	if len(wire) != 1 || (<-wire).Method != "thread/settings/update" {
		t.Fatal("expected just one settings write")
	}
	if err := worker.ControlOutside(ctx, request); err == nil || len(wire) != 0 {
		t.Fatal("accepted stale previous level")
	}
	rollout := scanner.files[request.ID].path
	contents, err := os.ReadFile(rollout)
	if err != nil {
		t.Fatal(err)
	}
	turn := string(contents) + `{"timestamp":"2026-12-11T10:00:00Z","type":"event_msg","payload":{"type":"task_started","turn_id":"turn-one"}}` + "\n"
	writeFile(t, rollout, turn)
	if err := worker.ControlOutside(ctx, request); err == nil || !strings.Contains(err.Error(), "状态已变化") || len(wire) != 0 {
		t.Fatal("accepted stale turn", err)
	}
	request.Action, request.PreviousEffort, request.Effort = "turn_effort", "high", "low"
	request.TurnID, request.TurnAt = "turn-one", time.Date(2026, 12, 11, 10, 0, 0, 0, time.UTC)
	if err := worker.ControlOutside(ctx, request); err != nil || len(wire) != 1 || (<-wire).Method != "turn/settings/update" {
		t.Fatal("single-turn change failed", err)
	}
	writeFile(t, rollout, turn+`{"type":"event_msg","payload":{"type":"exec_approval_request"}}`+"\n")
	if err := worker.ControlOutside(ctx, request); err == nil || !strings.Contains(err.Error(), "状态已变化") || len(wire) != 0 {
		t.Fatal("updated through new approval", err)
	}
}
