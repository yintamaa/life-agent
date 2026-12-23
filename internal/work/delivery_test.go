package work

import (
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/yintamaa/life-agent/internal/node"
	"github.com/yintamaa/life-agent/internal/store"
	"github.com/yintamaa/life-agent/pkg/agent"
)

type deliveryRT struct{ *scriptRT }

func (deliveryRT) Name() string { return "codex" }

// All forge operations, including the actual merge commit, stay in TempDir.
// The CLI stub reports the branch and SHA it reads from the local forge.
const deliveryCLI = `#!/bin/sh
set -eu
cd "$FIXTURE/forge"
echo "$4" >> ../calls
case "$4" in
get)
 if [ "$2" = issue ]; then
 echo '{"status":"success","data":{"result":{"content":[{"text":"{\"id\":42,\"name\":\"Add a greeting\",\"description\":\"print hello\"}"}]}}}'
 exit
 fi
 b=$(cat ../branch)
 h=$(git rev-parse "$b")
 [ ! -e ../drift ] || h=$(git rev-parse main)
 state=open
 if [ -e ../merged ];then state=merged;fi
 echo '{"status":"success","data":{"merge_request":{"Number":7,"SourceBranchName":"'"$b"'","TargetBranchName":"main","Status":"'"$state"'","Draft":false,"SquashCommits":false,"AutoMerge":false,"MergeCommitId":"'"$(git rev-parse main)"'"},"work_items":{"items":[{"external_id":"42"}]},"version":{"SourceCommitId":"'"$h"'"}}}'
 ;;
create)
 test "$7" = --head
 echo "$8" > ../branch
 git rev-parse "$8" >/dev/null
 echo '{"status":"success","data":{"MergeRequest":{"Number":7}}}'
 ;;
status)
 h=$(git rev-parse "$(cat ../branch)")
 echo '{"status":"success","data":{"merge_request":{"status":"open","number":7,"source_commit_id":"'"$h"'"},"mergeability":{"mergeable":true,"checks":[{"name":"checkNoConflict","passed":true},{"name":"checkAutomaticCheckPassed","passed":true},{"name":"checkReviewPassed","passed":true}]},"check_runs":{"items":[{"Conclusion":"succeeded"}]}}}'
 ;;
merge)
 git merge --no-ff -m merged "$(cat ../branch)" >/dev/null
 touch ../merged
 # Simulate a lost response after the forge committed.
 exit 1
 ;;
*) exit 2 ;;
esac`

func TestMeegoDelivery(t *testing.T) {
	ctx := t.Context()
	root := t.TempDir()
	t.Setenv("FIXTURE", root)
	t.Setenv("GIT_CONFIG_GLOBAL", filepath.Join(root, "gitconfig"))
	t.Setenv("GIT_CONFIG_NOSYSTEM", "1")
	t.Setenv("PATH", root+":"+os.Getenv("PATH"))
	write := func(path, body string) {
		if err := os.WriteFile(filepath.Join(root, path), []byte(body), 0700); err != nil {
			t.Fatal(err)
		}
	}
	git := func(args ...string) string {
		t.Helper()
		cmd := exec.CommandContext(ctx, "git", args...)
		cmd.Dir = root
		out, err := cmd.CombinedOutput()
		if err != nil {
			t.Fatalf("git %v: %v %s", args, err, out)
		}
		return strings.TrimSpace(string(out))
	}
	git("config", "--global", "user.name", "fixture")
	git("config", "--global", "user.email", "test@example.invalid")
	git("config", "--global", "url."+root+"/forge.insteadOf", "git@example.invalid:org/demo.git")
	git("init", "-b", "main", "forge")
	write("forge/README", "demo")
	git("-C", "forge", "add", ".")
	git("-C", "forge", "commit", "-m", "base")
	base := git("-C", "forge", "rev-parse", "HEAD")
	git("clone", "git@example.invalid:org/demo.git", "user")
	write("user/uncommitted", "private")
	write("adapter", deliveryCLI)
	write("codex", `#!/bin/sh
set -eu
test "$1" = sandbox
while [ "$1" != -- ];do shift;done
shift
exec "$@"`)
	m, _ := automationTest(t)
	m.Presets = []Preset{{Name: "dev", Node: "local", Workspace: "demo", Runtime: "codex"}}
	n, err := node.New(node.Config{Name: "local", DataDir: root, Workspaces: []node.Workspace{{Name: "demo", Path: filepath.Join(root, "user"), Worktree: true}}}, m, "/bin/true")
	if err != nil {
		t.Fatal(err)
	}
	rt := deliveryRT{&scriptRT{reply: func(spec agent.Spec) string {
		if _, e := os.Stat(filepath.Join(spec.Workdir, "uncommitted")); !os.IsNotExist(e) {
			t.Error("leaked user checkout")
		}
		if !strings.Contains(spec.Prompt, "Add a greeting") {
			t.Error("requirement missing")
		}
		switch {
		case strings.Contains(spec.Prompt, "「实现需求」"):
			if spec.ReadOnly {
				t.Error("implementation read-only")
			}
			if e := os.WriteFile(filepath.Join(spec.Workdir, "hello"), []byte("hello"), 0600); e != nil {
				t.Error(e)
			}
			return "implemented"
		case strings.Contains(spec.Prompt, "「编写测试」"):
			if spec.ReadOnly {
				t.Error("tests read-only")
			}
			body := "echo FAILED; exit 1"
			if strings.Contains(spec.Prompt, "自动修复") {
				body = "grep -q hello hello"
			}
			if e := os.WriteFile(filepath.Join(spec.Workdir, "test.sh"), []byte(body), 0600); e != nil {
				t.Error(e)
			}
			return "done"
		default:
			if !spec.ReadOnly {
				t.Error("writable reviewer")
			}
			if strings.Contains(spec.Prompt, "「编写技术方案」") {
				return "# Design\nAdd hello"
			}
			return `{"verdict":"pass","evidence":"checked hello","blockers":[]}`
		}
	}}}
	n.RegisterRuntime(rt)
	m.Attach(LocalLink{N: n})
	profile := DeliveryProfile{Adapter: filepath.Join(root, "adapter"), Agent: "dev", Project: "demo", Host: "example.invalid", Repo: "org/demo", Exclusive: true, Target: "main", Tests: []string{"sh", "test.sh"}}
	if e := m.ConfigureDelivery(root, "codex", n.Info(ctx), []DeliveryProfile{profile}); e != nil {
		t.Fatal(e)
	}
	if _, e := m.StartDelivery(ctx, "dev", "other/42"); e == nil {
		t.Fatal("wrong project")
	}
	r, err := m.StartDelivery(ctx, "dev", "https://example.invalid/demo/story/detail/42?ignored=1")
	if err != nil {
		t.Fatal(err)
	}
	again, e := m.StartDelivery(ctx, "dev", "demo/42")
	if e != nil || again.ID != r.ID {
		t.Fatal("duplicate run")
	}
	advance := func(stop int) {
		t.Helper()
		for range 300 {
			if r.State != store.RunRunning || r.Current == stop && stop == receipt {
				break
			}
			m.queueDelivery(ctx, r)
			m.Wait()
			time.Sleep(5 * time.Millisecond)
			r, err = m.store.WorkflowRun(ctx, r.ID)
			if err != nil {
				t.Fatal(err)
			}
		}
		if r.Current != stop {
			t.Fatalf("wanted %d, got %d %s %s", stop, r.Current, r.State, r.Error)
		}
	}
	act := func(q DeliveryDecision) {
		t.Helper()
		q.Revision = r.Revision
		r, err = m.DeliveryAction(ctx, r.ID, q)
		if err != nil {
			t.Fatal(err)
		}
	}
	advance(signOff)
	if e = m.Continue(ctx, r.Steps[design].TaskID, "bypass"); e == nil {
		t.Fatal("managed task resumed independently")
	}
	if r.State != store.RunWaiting || r.Steps[implement].TaskID != "" {
		t.Fatal("implementation before sign-off")
	}
	if _, e = m.WorkflowAction(ctx, r.ID, "confirm", r.Revision); e == nil {
		t.Fatal("generic approval")
	}
	stale := r.Revision
	act(DeliveryDecision{Action: "revise", Feedback: "add rollout"})
	advance(signOff)
	if _, e = m.DeliveryAction(ctx, r.ID, DeliveryDecision{Action: "design", Revision: stale}); e == nil {
		t.Fatal("stale approval")
	}
	act(DeliveryDecision{Action: "design"})
	advance(confirmMerge)
	if !r.Delivery.Repaired || len(r.Steps[writeTests].Previous) != 1 || r.Delivery.Tested == "" || r.Delivery.Tested != r.Delivery.Head || git("-C", "forge", "rev-parse", "main") != base {
		t.Fatal("bad evidence or early merge")
	}
	approve := DeliveryDecision{Action: "merge", MR: 7, Head: r.Delivery.Tested}
	if _, e = m.DeliveryAction(ctx, r.ID, DeliveryDecision{Action: "merge", Revision: r.Revision, Head: base, MR: 7}); e == nil {
		t.Fatal("wrong SHA accepted")
	}
	act(approve)
	write("drift", "1")
	advance(merge)
	if r.State != store.RunFailed {
		t.Fatal("changed head was accepted")
	}
	if err = os.Remove(filepath.Join(root, "drift")); err != nil {
		t.Fatal(err)
	}
	act(DeliveryDecision{Action: "retry"})
	advance(confirmMerge)
	if r.Delivery.Approved != "" {
		t.Fatal("grant reused")
	}
	act(approve)
	advance(receipt)
	// A restarted scheduler has no knowledge of the command's response.
	restored := New(m.store)
	restored.Presets = m.Presets
	if e = restored.ConfigureDelivery(root, "codex", n.Info(ctx), []DeliveryProfile{profile}); e != nil {
		t.Fatal(e)
	}
	m = restored
	advance(len(stages))
	calls, _ := os.ReadFile(filepath.Join(root, "calls"))
	if r.State != store.RunDone || strings.Count(string(calls), "merge\n") != 1 || strings.Count(string(calls), "create\n") != 1 {
		t.Fatalf("run %s, calls %s", r.State, calls)
	}
	if git("-C", "forge", "rev-parse", "HEAD^2") != r.Delivery.Tested || git("-C", "user", "rev-parse", "HEAD") != base {
		t.Fatal("unexpected checkout or merged version")
	}
}

func TestDeliveryReviewer(t *testing.T) {
	for _, bad := range []string{"tests passed", `{"verdict":"pass","evidence":"ok"}`, `{"verdict":"pass","evidence":"ok","blockers":["missing test"]}`, `{"verdict":"block","evidence":"unknown","blockers":[]}`} {
		if reviewVerdict(bad) == nil {
			t.Errorf("accepted %s", bad)
		}
	}
}
