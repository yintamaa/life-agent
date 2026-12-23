package api

import (
	"encoding/json"
	"net/http"
	"testing"

	"github.com/yintamaa/life-agent/internal/node"
	"github.com/yintamaa/life-agent/internal/store"
	"github.com/yintamaa/life-agent/internal/work"
)

func TestDeliveryLocalOnly(t *testing.T) {
	srv, db, _ := setup(t)
	srv.Work = work.New(db)
	srv.Work.Presets = []work.Preset{{Name: "local", Node: "n", Workspace: "w", Runtime: "codex"}}
	err := srv.Work.ConfigureDelivery(t.TempDir(), "codex", node.Info{Name: "n", Workspaces: []node.WorkspaceInfo{{Name: "w", Path: t.TempDir()}}}, []work.DeliveryProfile{{Adapter: "/example/adapter", Agent: "local", Tests: []string{"go", "test", "./..."}}})
	if err != nil {
		t.Fatal(err)
	}
	h := srv.Handler()
	const path = "http://127.0.0.1/api/dev/deliveries"
	const body = `{"agent":"local","input":"demo/42","repo":"injected","test":["untrusted"]}`
	headers := map[string]string{"X-Lifeagent-Admin": "1", "Content-Type": "application/json"}
	for _, blocked := range []map[string]string{nil, {"X-Lifeagent-Admin": "1", "X-Forwarded-For": "127.0.0.1"}, {"X-Lifeagent-Admin": "1", "Origin": "https://example.invalid"}} {
		if w := do(h, http.MethodPost, path, body, blocked); w.Code != 403 {
			t.Fatalf("unsafe origin %d", w.Code)
		}
	}
	w := do(h, http.MethodPost, path, body, headers)
	var r store.WorkflowRun
	if w.Code != 200 || json.Unmarshal(w.Body.Bytes(), &r) != nil || r.Delivery == nil || r.Delivery.Repo != "" || r.Steps[len(r.Steps)-1].Instruction != "代码评审" {
		t.Fatalf("%d %s", w.Code, w.Body.String())
	}
	if w = do(h, http.MethodPost, path+"/"+r.ID, `{"action":"cancel","revision":1}`, headers); w.Code != 200 {
		t.Fatal(w.Body.String())
	}
	var list struct{ Runs []store.WorkflowRun }
	w = do(h, http.MethodGet, path, "", headers)
	if w.Code != 200 || json.Unmarshal(w.Body.Bytes(), &list) != nil || len(list.Runs) != 1 || list.Runs[0].State != store.RunCancelled {
		t.Fatal(w.Body.String())
	}
}
