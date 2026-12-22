package work

import (
	"context"
	"path/filepath"
	"testing"
	"time"

	"github.com/yintamaa/life-agent/internal/node"
	"github.com/yintamaa/life-agent/internal/store"
	"github.com/yintamaa/life-agent/internal/triage"
	"github.com/yintamaa/life-agent/pkg/agent"
)

type pauseRuntime struct {
	started chan agent.Spec
	finish  bool
	skipID  bool
	name    string
}

func (r *pauseRuntime) Name() string                           { return r.name }
func (r *pauseRuntime) Detect(context.Context) (string, error) { return "test", nil }
func (r *pauseRuntime) Run(ctx context.Context, s agent.Spec, emit func(agent.Event)) error {
	if !r.skipID {
		emit(agent.Event{Type: agent.EvSession, SessionID: "native-id"})
	}
	r.started <- s
	if s.SessionID != "" {
		emit(agent.Event{Type: agent.EvResult, Text: "continued"})
		return nil
	}
	if r.finish {
		emit(agent.Event{Type: agent.EvResult, Text: "finished"})
	}
	<-ctx.Done()
	if !r.finish {
		emit(agent.Event{Type: agent.EvResult, Text: "cancelled", IsError: true})
	}
	return ctx.Err()
}

func TestRestartLocalTurn(t *testing.T) {
	for _, mode := range []string{"resume", "cancel", "finished", "moved", "read-only", "changed-session", "pending", "approval", "missing-session", "t3"} {
		t.Run(mode, func(t *testing.T) {
			ctx, cancel := context.WithTimeout(t.Context(), 8*time.Second)
			defer cancel()
			dir := t.TempDir()
			db := filepath.Join(dir, "db")
			rt := &pauseRuntime{started: make(chan agent.Spec, 4), finish: mode == "finished", skipID: mode == "missing-session", name: "claude-code"}
			if mode == "t3" {
				rt.name = "t3"
			}
			open := func(path string) (*Manager, *node.Node) {
				tr, _ := triage.New(triage.Config{})
				st, err := store.Open(db, tr)
				if err != nil {
					t.Fatal(err)
				}
				m := New(st)
				n, err := node.New(node.Config{Name: "local", DataDir: dir, Workspaces: []node.Workspace{{Name: "ws", Path: path}}}, m, "/bin/true")
				if err != nil {
					t.Fatal(err)
				}
				n.RegisterRuntime(rt)
				if err := m.AttachAfterRestart(ctx, LocalLink{N: n}); err != nil {
					t.Fatal(err)
				}
				return m, n
			}
			before, n := open(dir)
			task := store.Task{ID: "restart-test", Status: store.TaskQueued, Runtime: rt.Name(), Node: n.Name(), Workspace: "ws"}
			if err := before.store.CreateTask(ctx, task); err != nil {
				t.Fatal(err)
			}
			if err := n.RunTurn(ctx, taskTurn(task, "original", mode == "read-only")); err != nil {
				t.Fatal(err)
			}
			select {
			case <-rt.started:
			case <-ctx.Done():
				t.Fatal(ctx.Err())
			}
			if mode == "cancel" {
				if err := before.Cancel(ctx, task.ID); err != nil {
					t.Fatal(err)
				}
			}
			if mode == "pending" {
				before.pendingInputs.Store(task.ID, &PendingInput{ID: "p", Text: "next", Error: "preserve", inherited: "high"})
			}
			if mode == "approval" {
				if err := before.store.UpdateTask(ctx, task.ID, store.TaskPatch{Status: ptr(store.TaskWaiting)}); err != nil {
					t.Fatal(err)
				}
			}
			if err := before.PauseLocal(ctx, n); err != nil {
				t.Fatal(err)
			}
			if mode == "changed-session" {
				if err := before.store.UpdateTask(ctx, task.ID, store.TaskPatch{SessionID: ptr("other")}); err != nil {
					t.Fatal(err)
				}
			}
			if mode == "cancel" {
				waitStatus(t, before.store, task.ID, store.TaskCanceled)
			}
			before.Wait()
			before.store.Close()
			if mode == "moved" {
				dir = t.TempDir()
			}
			after, _ := open(dir)
			defer after.store.Close()
			defer after.Wait()
			switch mode {
			case "resume", "read-only", "pending":
				task = waitStatus(t, after.store, task.ID, store.TaskIdle)
				select {
				case s := <-rt.started:
					if s.Prompt != resumeInstruction || s.SessionID != "native-id" || s.Workdir != dir || s.ReadOnly != (mode == "read-only") || task.Result != "continued" {
						t.Fatalf("bad resume %+v", s)
					}
				default:
					t.Fatal("missing continuation")
				}
				if mode == "pending" {
					p := after.TaskControls(ctx, task).Pending
					if p == nil || p.ID != "p" || p.inherited != "high" {
						t.Fatal("lost queue")
					}
				}
			case "finished":
				if waitStatus(t, after.store, task.ID, store.TaskIdle).Result != "finished" {
					t.Fatal("lost result")
				}
			case "cancel":
				waitStatus(t, after.store, task.ID, store.TaskCanceled)
			default:
				waitStatus(t, after.store, task.ID, store.TaskFailed)
			}
			if err := after.RecoverLocalAutomation(ctx, n.Name()); err != nil {
				t.Fatal(err)
			}
			if len(rt.started) != 0 {
				t.Fatal("replayed")
			}
			if data, err := after.store.TakeRestart(ctx, task.ID); err != nil || data != nil {
				t.Fatal("ticket was not consumed", err)
			}
		})
	}
}
