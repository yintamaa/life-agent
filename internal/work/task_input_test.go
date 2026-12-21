package work

import (
	"testing"

	"github.com/yintamaa/life-agent/internal/store"
	"github.com/yintamaa/life-agent/pkg/agent"
)

func TestOrdinaryTaskInput(t *testing.T) {
	for _, stop := range []bool{false, true} {
		name := "continue"
		if stop {
			name = "cancel"
		}
		t.Run(name, func(t *testing.T) {
			ctx := t.Context()
			manager, database, runtime := assistantRig(t, func(agent.Spec) string { return "ok" })
			live := &inputMain{runtime, make(chan string, 2), make(chan struct{})}
			link, _ := manager.link("mac")
			link.(LocalLink).N.RegisterRuntime(live)
			task, err := manager.Create(ctx, CreateReq{Agent: "dev", Instruction: "hold-test"})
			if err != nil {
				t.Fatal(err)
			}
			controls := func() TaskControls {
				current, err := database.GetTask(ctx, task.ID)
				if err != nil {
					t.Fatal(err)
				}
				return manager.TaskControls(ctx, current)
			}
			waitFor(t, "live input", func() bool { return controls().Ticket != "" })
			send := func(action TaskAction) error { return manager.TaskAction(ctx, task.ID, action) }
			steer := TaskAction{Mode: "steer", Ticket: "expired", Text: "correct"}
			if send(steer) == nil {
				t.Fatal("stale ticket accepted")
			}
			steer.Ticket = controls().Ticket
			if err := send(steer); err != nil || <-live.input != steer.Text {
				t.Fatalf("steer failed: %v", err)
			}
			queue := TaskAction{Mode: "queue", Text: "follow up", TurnAt: task.TurnAt}
			if err := send(queue); err != nil || send(queue) == nil {
				t.Fatalf("queue must accept once: %v", err)
			}
			withdraw := TaskAction{Mode: "withdraw", Ticket: controls().Pending.ID}
			if send(withdraw) != nil || controls().Pending != nil || send(queue) != nil || send(withdraw) == nil {
				t.Fatal("withdraw must target only the original message")
			}
			if stop {
				if err := manager.Cancel(ctx, task.ID); err != nil {
					t.Fatal(err)
				}
				waitStatus(t, database, task.ID, store.TaskCanceled)
				waitFor(t, "recoverable unsent message", func() bool {
					pending := controls().Pending
					return pending != nil && pending.Error != "" && pending.Text == queue.Text
				})
				if len(runtime.prompts(task.ID)) != 0 {
					t.Fatal("unexpected continuation")
				}
			} else {
				close(live.release)
				prompts := promptsOf(t, runtime, task.ID, 2)
				waitStatus(t, database, task.ID, store.TaskIdle)
				manager.Wait()
				if len(prompts) != 2 || prompts[1] != queue.Text || controls().Pending != nil || send(steer) == nil {
					t.Fatal("invalid delivery after turn completion")
				}
			}
		})
	}
}
