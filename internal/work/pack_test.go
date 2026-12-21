package work

import (
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/yintamaa/life-agent/internal/store"
	"github.com/yintamaa/life-agent/pkg/workflow"
)

func TestPackDemoRecovery(t *testing.T) {
	ctx := t.Context()
	manager, _ := automationTest(t)
	if err := manager.ConfigurePacks("", nil, nil); err != nil {
		t.Fatal(err)
	}
	options := manager.PackOptions()
	if len(options) != 3 {
		t.Fatal(options)
	}
	for _, option := range options {
		req := PackRequest{ID: option.ID, Inputs: map[string]string{"issue": "100"}}
		if len(option.Inputs) == 2 {
			req.Inputs["question"] = "可以翻页吗"
		}
		preview, err := manager.PreviewPack(req)
		if err != nil {
			t.Fatal(err)
		}
		if _, err = manager.StartPack(ctx, req, "retry"); err == nil {
			t.Fatal("missing preview accepted")
		}
		req.Fingerprint = preview.Fingerprint
		run, err := manager.StartPack(ctx, req, "retry")
		if err != nil {
			t.Fatal(err)
		}
		again, err := manager.StartPack(ctx, req, "retry")
		if err != nil || run.ID != again.ID || run.Revision != again.Revision {
			t.Fatal("duplicate launch", err)
		}
		if len(option.Inputs) == 2 {
			if run.State != store.RunWaiting || run.Current != 2 {
				t.Fatal(run)
			}
			restarted := New(manager.store)
			if err = restarted.ConfigurePacks("", nil, nil); err != nil {
				t.Fatal(err)
			}
			old := run.Revision
			run, err = restarted.WorkflowAction(ctx, run.ID, "confirm", old)
			if err != nil {
				t.Fatal(err)
			}
			if _, err = restarted.WorkflowAction(ctx, run.ID, "confirm", old); err == nil {
				t.Fatal("stale approval accepted")
			}
		}
		if run.State != store.RunDone || !strings.Contains(run.Pack.Result, "100") {
			t.Fatal(run)
		}
		req.Inputs["issue"] = "200"
		if _, err = manager.StartPack(ctx, req, "retry"); err == nil {
			t.Fatal("key reused with changed inputs")
		}
	}
}

func TestPackComposition(t *testing.T) {
	ctx := t.Context()
	manager, _ := automationTest(t)
	if err := manager.ConfigurePacks("", nil, nil); err != nil {
		t.Fatal(err)
	}
	option := manager.PackOptions()[0]
	spec := workflow.Composition{
		Base: option.Base, Name: "核对需求标题", Result: "read.title",
		Steps: []workflow.ComposedStep{{ID: "read", Source: "fetch", Confirm: true, Refs: map[string]string{"id": "input.issue"}}},
	}
	req := PackRequest{ID: option.ID, Inputs: map[string]string{"issue": "42"}, Composition: &spec}
	preview, err := manager.PreviewPack(req)
	if err != nil || preview.Plan.Name != spec.Name || len(preview.Plan.Steps) != 1 {
		t.Fatal(preview, err)
	}
	req.Fingerprint = preview.Fingerprint
	spec.Result = "read.id"
	if _, err = manager.StartPack(ctx, req, "once"); err == nil {
		t.Fatal("changed result accepted without preview")
	}
	spec.Result = "read.title"
	run, err := manager.StartPack(ctx, req, "once")
	if err != nil || run.State != store.RunWaiting {
		t.Fatal(run, err)
	}
	restarted := New(manager.store)
	if err = restarted.ConfigurePacks("", nil, nil); err != nil {
		t.Fatal(err)
	}
	run, err = restarted.WorkflowAction(ctx, run.ID, "confirm", run.Revision)
	if err != nil || run.State != store.RunDone || !strings.Contains(run.Pack.Result, "42") {
		t.Fatal(run, err)
	}
	if len(manager.PackOptions()[0].Blueprint.Steps) != 2 || manager.PackOptions()[0].Base != option.Base {
		t.Fatal("mutated original")
	}
	spec.Steps[0].Refs["id"] = "read.title"
	if _, err = manager.PreviewPack(req); err == nil {
		t.Fatal("self reference accepted")
	}
	spec.Steps[0].Refs["id"] = "input.issue"
	req.ID = manager.PackOptions()[1].ID
	if _, err = manager.PreviewPack(req); err == nil {
		t.Fatal("copy crossed spaces")
	}
	support := manager.PackOptions()[2]
	spec.Base = support.Base
	spec.Steps[0].Source = "lookup"
	req.ID = support.ID
	if _, err = manager.PreviewPack(req); err == nil || !strings.Contains(err.Error(), "保留") {
		t.Fatal("required checkpoint removed", err)
	}
	spec.Steps = append(spec.Steps, workflow.ComposedStep{
		ID: "check", Source: "check", Confirm: true,
		Refs: map[string]string{"subject": "read.title", "context": "read.id"},
	})
	spec.Result = "check.text"
	preview, err = manager.PreviewPack(req)
	if err != nil || len(preview.Plan.Inputs) != 1 || preview.Plan.Steps[1].Actor != "reviewer-s" {
		t.Fatal(preview, err)
	}
	spec.Steps[1].Refs["instruction"] = "input.issue"
	if _, err = manager.PreviewPack(req); err == nil {
		t.Fatal("instruction override accepted")
	}
}

func TestPackProviderAndReadOnlyDraft(t *testing.T) {
	ctx := t.Context()
	manager, _ := automationTest(t)
	dir := t.TempDir()
	plugin := filepath.Join(dir, "reader")
	source := []byte("#!/bin/sh\ncat >/dev/null\necho called >>calls\necho '{\"id\":\"42\",\"title\":\"Scoped result\",\"revision\":\"1\"}'\n")
	if err := os.WriteFile(plugin, source, 0700); err != nil {
		t.Fatal(err)
	}
	var pack workflow.Pack
	if err := json.Unmarshal(packExample, &pack); err != nil {
		t.Fatal(err)
	}
	pack.Example = false
	pack.Bindings = pack.Bindings[:1]
	binding := &pack.Bindings[0]
	binding.Roles["reviewer"] = "dev"
	pack.Providers = map[string][]string{"reader@1": {"issue.read@1"}, nativeDraft: {"agent.draft@1"}}
	binding.Actions["issue.read@1"] = workflow.Target{Provider: "reader@1", Project: "alpha", Connection: "test"}
	binding.Actions["agent.draft@1"] = workflow.Target{Provider: nativeDraft}
	data, _ := json.Marshal(pack)
	if err := os.WriteFile(filepath.Join(dir, "pack.json"), data, 0600); err != nil {
		t.Fatal(err)
	}
	id := "engineering-a/test/engineering.review@1"
	grants := []PackGrant{
		{Binding: id, Action: "issue.read@1", Provider: "reader@1", Project: "alpha", Connection: "test", Executable: plugin, SHA256: fmt.Sprintf("%x", sha256.Sum256(source))},
		{Binding: id, Action: "agent.draft@1", Actor: "dev", Provider: nativeDraft},
	}
	files := []string{"pack.json"}
	for _, runtime := range []string{"agy", "t3", "traecli"} {
		manager.Presets[1].Runtime = runtime
		if err := manager.ConfigurePacks(dir, files, grants); err != nil {
			t.Fatal(err)
		}
		if _, err := manager.PreviewPack(PackRequest{ID: id, Inputs: map[string]string{"issue": "42"}}); err == nil {
			t.Fatalf("allowed read-only draft on %s", runtime)
		}
	}
	manager.Presets[1].Runtime = "claude-code"
	if err := manager.ConfigurePacks(dir, files, grants[:1]); err != nil {
		t.Fatal(err)
	}
	if _, err := manager.PreviewPack(PackRequest{ID: id, Inputs: map[string]string{"issue": "42"}}); err == nil || len(manager.PackOptions()) != 4 || manager.PackOptions()[0].Error == "" {
		t.Fatal("missing grant accepted or unrelated plans missing")
	}
	if err := manager.ConfigurePacks(dir, files, grants); err != nil {
		t.Fatal(err)
	}
	req := PackRequest{ID: id, Inputs: map[string]string{"issue": "42"}}
	preview, err := manager.PreviewPack(req)
	if err != nil {
		t.Fatal(err)
	}
	req.Fingerprint = preview.Fingerprint
	calls := filepath.Join(dir, "calls")
	if _, err = os.Stat(calls); !os.IsNotExist(err) {
		t.Fatal("preview executed reader")
	}
	run, err := manager.StartPack(ctx, req, "once")
	if err != nil {
		t.Fatal(err)
	}
	manager.queuePack(ctx, run)
	manager.queuePack(ctx, run)
	manager.Wait()
	run, err = manager.store.WorkflowRun(ctx, run.ID)
	if err != nil || run.Current != 1 || run.State != store.RunRunning {
		t.Fatal(run.Error, err)
	}
	task := waitStatus(t, manager.store, run.Steps[1].TaskID, store.TaskIdle)
	if restricted, err := manager.store.IsReadOnlyTask(ctx, task.ID); err != nil || !restricted || !strings.Contains(task.Instruction, "Scoped result") {
		t.Fatal(task, err)
	}
	manager.tickAutomation(ctx, time.Now())
	run, err = manager.store.WorkflowRun(ctx, run.ID)
	if err != nil || run.State != store.RunDone || !strings.Contains(run.Pack.Result, "report") {
		t.Fatal(run, err)
	}
	if data, err := os.ReadFile(calls); err != nil || string(data) != "called\n" {
		t.Fatal(string(data), err)
	}
	cancelled, err := manager.StartPack(ctx, req, "cancel")
	if err != nil {
		t.Fatal(err)
	}
	if _, err = manager.WorkflowAction(ctx, cancelled.ID, "cancel", cancelled.Revision); err != nil {
		t.Fatal(err)
	}
	manager.queuePack(ctx, cancelled)
	manager.Wait()
	stopped, err := manager.store.WorkflowRun(ctx, cancelled.ID)
	if err != nil || stopped.State != store.RunCancelled || stopped.Current != 0 {
		t.Fatal(stopped, err)
	}
	if data, err := os.ReadFile(calls); err != nil || string(data) != "called\n" {
		t.Fatal("stale reservation executed")
	}
	wrong := PackRequest{ID: id, Inputs: map[string]string{"issue": "43"}}
	preview, err = manager.PreviewPack(wrong)
	if err != nil {
		t.Fatal(err)
	}
	wrong.Fingerprint = preview.Fingerprint
	mismatch, err := manager.StartPack(ctx, wrong, "mismatch")
	if err != nil {
		t.Fatal(err)
	}
	manager.queuePack(ctx, mismatch)
	manager.Wait()
	mismatch, err = manager.store.WorkflowRun(ctx, mismatch.ID)
	if err != nil || mismatch.State != store.RunFailed || mismatch.Current != 0 || !strings.Contains(mismatch.Error, "编号") {
		t.Fatal(mismatch, err)
	}
	run, err = manager.StartPack(ctx, req, "tampered")
	if err != nil {
		t.Fatal(err)
	}
	if err = os.WriteFile(plugin, []byte("changed"), 0700); err != nil {
		t.Fatal(err)
	}
	manager.queuePack(ctx, run)
	manager.Wait()
	run, err = manager.store.WorkflowRun(ctx, run.ID)
	if err != nil || run.State != store.RunFailed || !strings.Contains(run.Error, "变更") {
		t.Fatal(run, err)
	}
	if err = os.WriteFile(plugin, source, 0700); err != nil {
		t.Fatal(err)
	}
	restarted := New(manager.store)
	if err = restarted.ConfigurePacks("", nil, nil); err != nil {
		t.Fatal(err)
	}
	run, err = restarted.WorkflowAction(ctx, run.ID, "retry", run.Revision)
	if err != nil {
		t.Fatal(err)
	}
	restarted.tickAutomation(ctx, time.Now())
	restarted.Wait()
	run, err = manager.store.WorkflowRun(ctx, run.ID)
	if err != nil || run.State != store.RunFailed || !strings.Contains(run.Error, "绑定") {
		t.Fatal(run, err)
	}
}
