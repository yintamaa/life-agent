package work

import (
	"crypto/sha256"
	"fmt"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/yintamaa/life-agent/internal/store"
)

func TestPackExampleCancelDuringRead(t *testing.T) {
	ctx := t.Context()
	manager, _ := automationTest(t)
	dir := t.TempDir()
	plugin := filepath.Join(dir, "reader")
	source := []byte(`#!/bin/sh
if [ "$1" = auth ]; then
 echo '{"authenticated":true}'
 exit
fi
echo "$@" > "$(dirname "$0")/request"
exec sleep 10
`)
	if err := os.WriteFile(plugin, source, 0700); err != nil {
		t.Fatal(err)
	}
	grant := PackGrant{
		Binding: "engineering/test/issue.title@1", Action: "issue.read@1", Provider: "meegle.cli@1",
		Connection: "local-reader", Project: "example", Executable: plugin, SHA256: fmt.Sprintf("%x", sha256.Sum256(source)),
	}
	if err := manager.ConfigurePacks("../../docs", []string{"workflow-meego.json"}, []PackGrant{grant}); err != nil {
		t.Fatal(err)
	}
	req := PackRequest{ID: grant.Binding, Inputs: map[string]string{"issue": "42"}}
	preview, err := manager.PreviewPack(req)
	if err != nil {
		t.Fatal(err)
	}
	step := preview.Plan.Steps[0]
	step.Contract.Outputs = map[string]string{"title": "string"}
	if _, _, err = manager.packGrant(grant.Binding, step, []PackGrant{grant}); err == nil {
		t.Fatal("accepted incompatible issue.read@1")
	}
	req.Fingerprint = preview.Fingerprint
	run, err := manager.StartPack(ctx, req, "cancel-in-flight")
	if err != nil {
		t.Fatal(err)
	}
	manager.queuePack(ctx, run)
	// Allow for CLI authentication and process startup before timing cancellation.
	deadline := time.Now().Add(12 * time.Second)
	for {
		if data, err := os.ReadFile(filepath.Join(dir, "request")); err == nil && len(data) > 0 {
			break
		}
		if time.Now().After(deadline) {
			current, err := manager.store.WorkflowRun(ctx, run.ID)
			t.Fatalf("plugin did not receive the request: state=%s reason=%q lookup=%v", current.State, current.Error, err)
		}
		time.Sleep(10 * time.Millisecond)
	}
	if manager.PrepareHubUpgrade(func() error { return nil }) == nil {
		t.Fatal("Hub accepted a handover during a running plugin read")
	}
	deadline = time.Now().Add(3 * time.Second)
	stopped, err := manager.WorkflowAction(ctx, run.ID, "cancel", run.Revision)
	if err != nil {
		t.Fatal(err)
	}
	manager.Wait()
	current, err := manager.store.WorkflowRun(ctx, run.ID)
	if err != nil || current.State != "cancelled" || current.Revision != stopped.Revision || current.Pack.Result != "" || time.Now().After(deadline) {
		t.Fatal("cancel did not interrupt the active read", current, err)
	}
	if err := manager.PrepareHubUpgrade(func() error { return nil }); err != nil {
		t.Fatal("cancelled plugin still blocks a handover", err)
	}
}

func TestMeeglePack(t *testing.T) {
	manager, _ := automationTest(t)
	ctx := t.Context()
	plugin := filepath.Join(t.TempDir(), "reader")
	source := []byte(`#!/bin/sh
set -eu
if [ "$1" = auth ]; then echo '{"authenticated":true}'; exit; fi
test "$*" = 'workitem get --project-key example --work-item-id 42 --format json --envelope'
echo '{"data":{"work_item_attribute":{"work_item_id":42,"work_item_name":"Release notes"},"description":"other fields"}}'
`)
	if err := os.WriteFile(plugin, source, 0700); err != nil {
		t.Fatal(err)
	}
	grant := PackGrant{Binding: "engineering/test/issue.title@1", Action: "issue.read@1", Provider: "meegle.cli@1", Connection: "local-reader", Project: "example", Executable: plugin, SHA256: fmt.Sprintf("%x", sha256.Sum256(source))}
	if err := manager.ConfigurePacks("../../docs", []string{"workflow-meego.json"}, []PackGrant{grant}); err != nil {
		t.Fatal(err)
	}
	req := PackRequest{ID: grant.Binding, Inputs: map[string]string{"issue": "42"}}
	preview, err := manager.PreviewPack(req)
	if err != nil {
		t.Fatal(err)
	}
	req.Fingerprint = preview.Fingerprint
	run, err := manager.StartPack(ctx, req, "public-reader")
	if err != nil {
		t.Fatal(err)
	}
	manager.queuePack(ctx, run)
	manager.Wait()
	result, err := manager.store.WorkflowRun(ctx, run.ID)
	if err != nil || result.State != store.RunDone || result.Pack.Result != "Release notes" || len(result.Steps[0].Fields) != 3 || len(result.Steps[0].Fields["revision"]) != 64 {
		t.Fatal(err, result.Error, result.State)
	}
	if err := os.WriteFile(plugin, []byte("#!/bin/sh\nexit 1"), 0700); err != nil {
		t.Fatal(err)
	}
	if _, _, e := manager.packGrant(grant.Binding, preview.Plan.Steps[0], []PackGrant{grant}); e == nil {
		t.Fatal("changed binary accepted")
	}
}
