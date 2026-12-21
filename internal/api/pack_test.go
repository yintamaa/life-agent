package api

import (
	"encoding/json"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/yintamaa/life-agent/internal/store"
	"github.com/yintamaa/life-agent/internal/work"
)

func TestPackHTTP(t *testing.T) {
	server, db, _ := setup(t)
	server.Work = work.New(db)
	if err := server.Work.ConfigurePacks("", nil, nil); err != nil {
		t.Fatal(err)
	}
	handler := server.Handler()
	call := func(path string, body any, admin bool, status int, dst any) {
		t.Helper()
		method := "POST"
		if body == nil {
			method = "GET"
		}
		data, _ := json.Marshal(body)
		request := httptest.NewRequest(method, "http://127.0.0.1/api/"+path, strings.NewReader(string(data)))
		request.RemoteAddr = "127.0.0.1:12345"
		request.Header.Set("Idempotency-Key", "test")
		request.Header.Set("Content-Type", "application/json")
		if admin {
			request.Header.Set("X-Lifeagent-Admin", "1")
		}
		response := httptest.NewRecorder()
		handler.ServeHTTP(response, request)
		if response.Code != status {
			t.Fatalf("%s: %d %s", path, response.Code, response.Body)
		}
		if dst != nil {
			if err := json.Unmarshal(response.Body.Bytes(), dst); err != nil {
				t.Fatal(err)
			}
		}
	}
	var options []work.PackOption
	call("workflow-packs", nil, false, 403, nil)
	call("workflow-packs", nil, true, 200, &options)
	if len(options) != 3 {
		t.Fatal(options)
	}
	req := work.PackRequest{ID: "demo/support/test/support.reply@1", Inputs: map[string]string{"issue": "72", "question": "本周能上线吗"}}
	var preview work.PackPreview
	call("workflow-packs/preview", map[string]any{"id": req.ID, "provider": "other"}, true, 400, nil)
	call("workflow-packs/preview", req, true, 200, &preview)
	if runs, err := db.WorkflowRuns(t.Context(), false); err != nil || len(runs) != 0 {
		t.Fatal("preview produced runs", runs, err)
	}
	req.Fingerprint = preview.Fingerprint
	var run store.WorkflowRun
	call("workflow-packs/runs", req, false, 403, nil)
	call("workflow-packs/runs", req, true, 200, &run)
	if run.State != "waiting" || run.Current != 2 {
		t.Fatal(run)
	}
	action := "workflow-runs/" + run.ID + "/confirm"
	body := map[string]int{"revision": run.Revision}
	call(action, body, false, 403, nil)
	call(action, body, true, 200, &run)
	if run.State != "done" || !strings.Contains(run.Pack.Result, "本周能上线吗") {
		t.Fatal(run)
	}
	call(action, body, true, 400, nil)
}
