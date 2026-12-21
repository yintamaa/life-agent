package api

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/yintamaa/life-agent/internal/store"
	"github.com/yintamaa/life-agent/internal/work"
)

func TestTaskQueueAcrossClients(t *testing.T) {
	server, database, _ := setup(t)
	server.Work = work.New(database)
	task := store.Task{ID: "t-test-queue", Title: "排队", Status: store.TaskQueued, Runtime: "codex"}
	if err := database.CreateTask(t.Context(), task); err != nil {
		t.Fatal(err)
	}
	path := "/api/tasks/" + task.ID
	phone := server.PhoneHandler()
	web := server.Handler()
	call := func(client, body string, want int) work.TaskControls {
		t.Helper()
		method, endpoint := http.MethodGet, path
		if body != "" {
			method, endpoint = http.MethodPost, path+"/action"
		}
		request := httptest.NewRequest(method, endpoint, strings.NewReader(body))
		response := httptest.NewRecorder()
		if client == "Web" {
			web.ServeHTTP(response, request)
		} else {
			request.Header.Set("User-Agent", client)
			phone(false, response, request)
		}
		if response.Code != want {
			t.Fatalf("%s: %d %s", client, response.Code, response.Body)
		}
		var detail struct{ Controls work.TaskControls }
		if method == http.MethodGet {
			if err := json.Unmarshal(response.Body.Bytes(), &detail); err != nil {
				t.Fatal(err)
			}
		}
		return detail.Controls
	}
	for _, client := range []string{"Web", "LifeAgentAndroid/0.3.4", "LifeAgentIOS/0.1.0"} {
		controls := call(client, "", 200)
		if !controls.Queue || controls.Pending != nil || controls.Ticket != "" {
			t.Fatalf("unexpected controls: %+v", controls)
		}
		call(client, `{"mode":"steer","text":"stale","ticket":"old"}`, 409)
		call(client, `{"mode":"queue","text":"next"}`, 204)
		call("Web", `{"mode":"queue","text":"duplicate"}`, 409)
		pending := call("LifeAgentIOS/0.1.0", "", 200).Pending
		if pending == nil || pending.Text != "next" {
			t.Fatal("pending message not shared")
		}
		call("LifeAgentAndroid/0.3.4", `{"mode":"withdraw","ticket":"`+pending.ID+`"}`, 204)
		if call("Web", "", 200).Pending != nil {
			t.Fatal("withdrawal not reflected")
		}
	}
}
