package api

import (
	"encoding/json"
	"fmt"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/yintamaa/life-agent/internal/connector"
	"github.com/yintamaa/life-agent/internal/model"
	"github.com/yintamaa/life-agent/internal/store"
	"github.com/yintamaa/life-agent/internal/work"
)

func TestTemplateAndWorkflowHTTP(t *testing.T) {
	srv, db, _ := setup(t)
	srv.Work = work.New(db)
	srv.Work.Presets = []work.Preset{{Name: "dev", Node: "offline", Workspace: "repo", Runtime: "claude-code"}}
	h := srv.Handler()
	call := func(method, url, body string, status int, out any) {
		t.Helper()
		w := do(h, method, "/api/"+url, body, map[string]string{"Idempotency-Key": "launch", "Content-Type": "application/json"})
		if w.Code != status {
			t.Fatalf("%s %s %d: %s", method, url, w.Code, w.Body)
		}
		if out != nil {
			if err := json.Unmarshal(w.Body.Bytes(), out); err != nil {
				t.Fatal(err)
			}
		}
	}
	for _, body := range []string{
		`{"kind":"resident","name":"bad","agent":"dev","task_id":"untrusted"}`,
		`{"kind":"resident","name":"bad","agent":"dev","interval_minutes":1,"prompt":"run"}`,
		`{"kind":"team","name":"bad","agent":"dev","members":["missing"]}`,
		`{"kind":"workflow","name":"bad","steps":[]}`,
		`{"kind":"workflow","name":"bad","steps":[{"agent":"dev","instruction":" "}]}`,
	} {
		call("POST", "templates", body, 400, nil)
	}
	var saved store.Template
	body := `{"kind":"workflow","name":"test","steps":[{"agent":"dev","instruction":"check","confirm":true}]}`
	call("POST", "templates", body, 200, &saved)
	call("POST", "templates", body, 400, nil)
	path := "templates/" + saved.ID
	launch := path + "/runs"
	call("POST", launch, `{"conversation_id":"missing"}`, 404, nil)
	var run store.WorkflowRun
	call("POST", launch, `{"conversation_id":"x:c","instruction":"sample"}`, 200, &run)
	if run.State != store.RunWaiting || run.ID == "" {
		t.Fatal(run)
	}
	var counts map[string]int
	call("GET", "counts", "", 200, &counts)
	if counts["workflow_waiting"] != 1 {
		t.Fatal(counts)
	}
	call("PUT", path, strings.Replace(body, "check", "changed", 1), 200, nil)
	var next store.WorkflowRun
	call("POST", launch, `{}`, 200, &next)
	if next.ID != run.ID || next.Steps[0].Instruction != "check" {
		t.Fatal("retry lost snapshot")
	}
	route := "workflow-runs/" + run.ID
	call("POST", route+"/confirm", `{"revision":0}`, 400, nil)
	revision := func(r store.WorkflowRun) string { return fmt.Sprintf(`{"revision":%d}`, r.Revision) }
	call("POST", route+"/confirm", revision(run), 200, &next)
	if next.State != store.RunFailed || next.Error == "" {
		t.Fatal(next)
	}
	call("POST", route+"/confirm", revision(run), 400, nil)
	call("POST", route+"/cancel", revision(next), 200, nil)
	call("DELETE", path, "", 204, nil)
	var list []store.WorkflowRun
	call("GET", "workflow-runs", "", 200, &list)
	if len(list) != 1 || list[0].State != store.RunCancelled {
		t.Fatal(list)
	}
	call("GET", "counts", "", 200, &counts)
	if counts["workflow_waiting"] != 0 {
		t.Fatal(counts)
	}
}

type restrictedConn struct{ *fakeConn }

func (*restrictedConn) CanSendTo(id string) bool { return id == "allowed" }

func TestSourcesAndChatGates(t *testing.T) {
	srv, db, fc := setup(t)
	srv.Connectors["x"] = &restrictedConn{fc}
	srv.Statuses["x"] = connector.NewStatus(fc, nil)
	ctx := t.Context()
	c := model.Conversation{ID: "mail:old:1", NativeID: "1", Source: "mail:old", Platform: "mail", Title: "old", Kind: model.KindMail}
	if err := db.UpsertConversation(ctx, c); err != nil {
		t.Fatal(err)
	}
	if err := db.IngestMessages(ctx, []model.Message{{ID: "mail:old:m", ConversationID: c.ID, Source: c.Source, SentAt: time.Now(), Text: "past"}}); err != nil {
		t.Fatal(err)
	}
	h := srv.Handler()
	get := func(path string, out any) {
		w := do(h, http.MethodGet, "/api/"+path, "", nil)
		if w.Code != 200 {
			t.Fatal(w.Code, w.Body)
		}
		if err := json.Unmarshal(w.Body.Bytes(), out); err != nil {
			t.Fatal(err)
		}
	}
	var status []struct {
		ID, State string
		Counts    map[string]int
	}
	get("sources", &status)
	if len(status) != 1 {
		t.Fatal(status)
	}
	get("sources?counts=1", &status)
	if len(status) != 2 || status[0].Counts["unread"] != 1 || status[1].State != model.StateDisabled {
		t.Fatal(status)
	}
	var rows []store.ConversationRow
	get("conversations?source=x&source=mail%3Aold", &rows)
	if len(rows) != 2 || rows[0].CanSend || rows[1].CanSend {
		t.Fatal(rows)
	}
	var detail store.ConversationRow
	get("conversations/x%3Ac", &detail)
	if detail.ID != "x:c" || detail.CanSend {
		t.Fatal(detail)
	}
	if w := do(h, "POST", "/api/conversations/x:c/send", `{"text":"no"}`, nil); w.Code != 501 {
		t.Fatal(w.Code, w.Body)
	}
}
