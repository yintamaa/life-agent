package api

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/yintamaa/life-agent/internal/store"
	"github.com/yintamaa/life-agent/internal/work"
)

func TestSessionOriginAcrossClients(t *testing.T) {
	server, database, _ := setup(t)
	server.Work = work.New(database)
	for _, task := range []store.Task{
		{ID: "lead", Status: store.TaskIdle, Team: &store.Team{Role: store.TeamLead, AutoStart: true}},
		{ID: "child", Status: store.TaskRunning, ParentID: "lead", Team: &store.Team{Role: store.TeamSub}},
		{ID: "closed", Status: store.TaskDone, ParentID: "lead", Team: &store.Team{Role: store.TeamSub}},
	} {
		if err := database.CreateTask(t.Context(), task); err != nil {
			t.Fatal(err)
		}
	}
	web, phone := server.Handler(), server.PhoneHandler()
	for _, client := range []string{"Web", "LifeAgentAndroid/0.3.4", "LifeAgentIOS/0.1.0"} {
		t.Run(client, func(t *testing.T) {
			nested := httptest.NewRequest(http.MethodGet, "/api/tasks?status=active&origin=manual&limit=1&children=1", nil)
			output := httptest.NewRecorder()
			if client == "Web" {
				web.ServeHTTP(output, nested)
			} else {
				nested.Header.Set("User-Agent", client)
				phone(false, output, nested)
			}
			var sessions []store.SessionTask
			if output.Code != http.StatusOK || json.Unmarshal(output.Body.Bytes(), &sessions) != nil ||
				len(sessions) != 1 || sessions[0].ID != "lead" || len(sessions[0].Children) != 2 {
				t.Fatalf("unexpected child summaries: %d %s", output.Code, output.Body)
			}
			statuses := map[string]string{}
			for _, child := range sessions[0].Children {
				statuses[child.ID] = child.Status
			}
			if statuses["closed"] != store.TaskDone || statuses["child"] != store.TaskRunning {
				t.Fatal(statuses)
			}
			for _, check := range []struct {
				path, id  string
				automatic bool
			}{
				{"?status=active&origin=manual&limit=1", "lead", false},
				{"?status=active&origin=automatic&limit=1", "child", true},
				{"/lead/children", "child", false},
				{"?status=active&origin=manual&limit=1", "lead", false},
			} {
				request := httptest.NewRequest(http.MethodGet, "/api/tasks"+check.path, nil)
				response := httptest.NewRecorder()
				if client == "Web" {
					web.ServeHTTP(response, request)
				} else {
					request.Header.Set("User-Agent", client)
					phone(false, response, request)
				}
				var rows []store.Task
				want := 1
				if check.path == "/lead/children" {
					want = 2
				}
				if response.Code != http.StatusOK || json.Unmarshal(response.Body.Bytes(), &rows) != nil ||
					len(rows) != want || rows[0].ID != check.id || rows[0].Automatic != check.automatic {
					t.Fatalf("%s: %d %s", check.path, response.Code, response.Body)
				}
			}
		})
	}
}
