package work

import (
	"path/filepath"
	"testing"

	"github.com/yintamaa/life-agent/internal/store"
	"github.com/yintamaa/life-agent/pkg/agent"
	"github.com/yintamaa/life-agent/pkg/workspace"
)

func TestLocalWorkspaceTargetAcrossReconnect(t *testing.T) {
	ctx := t.Context()
	live := &liveLocalRuntime{make(chan agent.Spec, 8), make(chan string, 2), make(chan struct{}), make(chan struct{})}
	r := newLocalRig(t, live)
	project, err := workspace.Inspect(ctx, t.TempDir(), false)
	if err != nil {
		t.Fatal(err)
	}
	project.Name = "other"
	if _, err := r.m.AddWorkspace(ctx, "desktop", project); err != nil {
		t.Fatal(err)
	}
	req := CreateReq{Node: "desktop", Workspace: project.Name, Runtime: "codex", Instruction: "hello"}
	for _, bad := range []workspace.Location{{Path: filepath.Join(project.Path, "sub")}, {Path: project.Path, Worktree: true}} {
		req.WorkspaceTarget = &bad
		if task, err := r.m.Create(ctx, req); err == nil || task.ID != "" {
			t.Fatal("stored changed target", task, err)
		}
	}
	if tasks, err := r.m.store.TasksByOrigin(ctx, "", 10, ""); err != nil || len(tasks) != 0 {
		t.Fatal(tasks, err)
	}
	req.WorkspaceTarget = &project.Location
	task, err := r.m.Create(ctx, req)
	if err != nil {
		t.Fatal(err)
	}
	first := waitStatus(t, r.m.store, task.ID, store.TaskIdle)
	if s := <-live.started; s.Workdir != project.Path || first.Workspace != "other" || first.SessionID == "" {
		t.Fatal("wrong folder", s.Workdir, first)
	}
	r.close()
	r.open()
	if len(r.m.Nodes(ctx)[0].Info.Workspaces) != 2 {
		t.Fatal("reconnect lost project")
	}
	if err := r.m.Continue(ctx, task.ID, "again"); err != nil {
		t.Fatal(err)
	}
	waitStatus(t, r.m.store, task.ID, store.TaskIdle)
	if s := <-live.started; s.SessionID != first.SessionID || s.Workdir != project.Path {
		t.Fatal("changed thread", s.Workdir)
	}
}
