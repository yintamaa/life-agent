package work

import (
	"context"
	"errors"
	"slices"
	"strings"
	"sync/atomic"
	"testing"

	"github.com/yintamaa/life-agent/internal/store"
	"github.com/yintamaa/life-agent/pkg/agent"
)

type nativeMainTest struct {
	*scriptRT
	name            string
	loggedOut, fail bool
	calls           atomic.Int32
}

func (r *nativeMainTest) Name() string { return r.name }
func (r *nativeMainTest) CheckLogin(context.Context) error {
	if r.loggedOut {
		return errors.New("login required")
	}
	return nil
}
func (r *nativeMainTest) Run(ctx context.Context, s agent.Spec, emit func(agent.Event)) error {
	r.calls.Add(1)
	if r.fail {
		return errors.New("unknown delivery")
	}
	if s.PublishInput != nil || s.Chat != nil || s.Approve != nil || s.Effort != "" || s.ReadOnly || s.ForkFrom != "" {
		return errors.New("unsupported capability passed")
	}
	return r.scriptRT.Run(ctx, s, func(e agent.Event) {
		if e.Type == agent.EvSession {
			e.SessionID = r.name + "-thread"
		}
		emit(e)
	})
}

func TestNativeAssistantSwitchAndRecovery(t *testing.T) {
	ctx := t.Context()
	reply := func(agent.Spec) string { return "answer" }
	m, _, _ := assistantRig(t, reply)
	l, _ := m.link("mac")
	n := l.(LocalLink).N
	t3 := &nativeMainTest{scriptRT: &scriptRT{reply: reply}, name: "t3"}
	trae := &nativeMainTest{scriptRT: &scriptRT{reply: reply}, name: "traecli", loggedOut: true}
	n.RegisterRuntime(t3)
	n.RegisterRuntime(trae)
	if _, opts := m.RuntimeOptions(ctx); !slices.Equal(opts, []string{"claude-code", "t3", "traecli"}) {
		t.Fatal(opts)
	}
	old := n.Info(ctx)
	old.Runtimes = slices.Clone(old.Runtimes)
	for i := range old.Runtimes {
		old.Runtimes[i].MainTurns = false
	}
	if opts := assistantRuntimes(old, "repo"); !slices.Equal(opts, []string{"claude-code"}) {
		t.Fatal(opts)
	}
	for _, name := range []string{"traecli", "t3"} {
		cat, err := m.AssistantModels(ctx, name)
		if err != nil || cat.CanEffort || cat.VerificationRequired != (name == "traecli") {
			t.Fatal(name, cat, err)
		}
	}
	for _, choice := range []store.ModelChoice{{Model: "other"}, {Effort: "high"}} {
		if _, err := m.AskWithRuntime(ctx, "bad", &choice, "t3", ""); err == nil {
			t.Fatal("accepted unsupported override")
		}
	}
	first, err := m.AskWithRuntime(ctx, "first", nil, "t3", "")
	if err != nil {
		t.Fatal(err)
	}
	wait := func(turns int) {
		waitFor(t, "native main", func() bool {
			cur, ok := m.Main(ctx)
			return ok && !mainBusy(cur) && cur.Team.Turns == turns
		})
	}
	wait(1)
	if _, err = m.AskWithRuntime(ctx, "not sent", nil, "traecli", first.ID); err == nil || !strings.Contains(err.Error(), "login") {
		t.Fatal(err)
	}
	cur, _ := m.Main(ctx)
	if cur.Runtime != "t3" || cur.SessionID != "t3-thread" || trae.calls.Load() != 0 {
		t.Fatal("failed preflight replaced the current thread")
	}
	trae.loggedOut = false
	if _, err = m.AskWithRuntime(ctx, "second", nil, "traecli", first.ID); err != nil {
		t.Fatal(err)
	}
	wait(2)
	if _, err = m.AskWithRuntime(ctx, "third", nil, "t3", first.ID); err != nil {
		t.Fatal(err)
	}
	wait(3)
	cur, _ = m.Main(ctx)
	if cur.Team.Sessions["traecli"].SessionID != "traecli-thread" || cur.SessionID != "t3-thread" || t3.specs[1].SessionID != "t3-thread" || !strings.Contains(t3.specs[1].Prompt, "second") {
		t.Fatal("lost session or context")
	}
}

func TestNativeFailureDoesNotResubmit(t *testing.T) {
	m, _, _ := assistantRig(t, func(agent.Spec) string { return "" })
	l, _ := m.link("mac")
	r := &nativeMainTest{scriptRT: &scriptRT{}, name: "t3", fail: true}
	l.(LocalLink).N.RegisterRuntime(r)
	if _, err := m.AskWithRuntime(t.Context(), "test", nil, "t3", ""); err != nil {
		t.Fatal(err)
	}
	waitFor(t, "failed turn settled", func() bool {
		main, ok := m.Main(t.Context())
		return ok && !mainBusy(main) && main.Status == store.TaskFailed && len(main.Team.Inbox) == 0
	})
	if r.calls.Load() != 1 {
		t.Fatal("ambiguous turn replayed")
	}
}
