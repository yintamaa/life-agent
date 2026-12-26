package api

import (
	"net/http"
	"strings"
	"testing"

	"github.com/yintamaa/life-agent/internal/store"
	"github.com/yintamaa/life-agent/internal/work"
)

func TestAssistantEndpoints(t *testing.T) {
	srv, st, _ := setup(t)
	h := srv.Handler()
	if w := do(h, "GET", "/api/assistant", "", nil); w.Code != http.StatusServiceUnavailable {
		t.Fatalf("without work: %d", w.Code)
	}
	srv.Work = work.New(st)
	w := do(h, "GET", "/api/assistant", "", nil)
	if w.Code != 200 || !strings.Contains(w.Body.String(), `"main":null`) || !strings.Contains(w.Body.String(), `"notes":[]`) ||
		!strings.Contains(w.Body.String(), `"agent_ready":false`) {
		t.Fatalf("state: %d %s", w.Code, w.Body.String())
	}
	if w := do(h, "POST", "/api/assistant/messages", `{"text":"  "}`, nil); w.Code != 400 {
		t.Fatalf("empty message: %d", w.Code)
	}
	if w := do(h, "POST", "/api/assistant/messages", `{"text":"做点事"}`, nil); w.Code != 400 || !strings.Contains(w.Body.String(), "没有可用的 Agent") {
		t.Fatalf("no agents: %d %s", w.Code, w.Body.String())
	}
	if w := do(h, "POST", "/api/assistant/notes/nope", `{"action":"accept"}`, nil); w.Code != 404 {
		t.Fatalf("unknown note: %d", w.Code)
	}
	if w := do(h, "POST", "/api/assistant/handoff", "", nil); w.Code != http.StatusConflict {
		t.Fatalf("handoff without main: %d", w.Code)
	}
	if w := do(h, "GET", "/api/counts", "", nil); !strings.Contains(w.Body.String(), `"notes_needs":0`) {
		t.Fatalf("counts: %s", w.Body.String())
	}
}

func TestAssistantQuestionsCountOnlyCurrentTopic(t *testing.T) {
	srv, st, _ := setup(t)
	srv.Work = work.New(st)
	h, ctx := srv.Handler(), t.Context()
	check := func(want string) {
		t.Helper()
		w := do(h, "GET", "/api/counts", "", nil)
		if w.Code != 200 || !strings.Contains(w.Body.String(), `"assistant_questions":`+want) || strings.Contains(w.Body.String(), "private") {
			t.Fatal(w.Code, w.Body.String())
		}
	}
	check("0")
	team := store.Team{Role: store.TeamMain, Questions: map[string]string{"a": "private", "b": "second question"}}
	for _, id := range []string{"old", "current"} {
		if err := st.CreateTask(ctx, store.Task{ID: id, Status: store.TaskIdle, Team: &team}); err != nil {
			t.Fatal(err)
		}
	}
	if err := st.SetCursor(ctx, "assistant", "main", "current"); err != nil {
		t.Fatal(err)
	}
	check("2")
	team.Retired = true
	if err := st.UpdateTask(ctx, "current", store.TaskPatch{Team: &team}); err != nil {
		t.Fatal(err)
	}
	check("0")
}

func TestAssistantIntegration(t *testing.T) {
	srv, st, _ := setup(t)
	srv.Work = work.New(st)
	srv.Auth = NewAuthenticator(AuthConfig{})
	h := srv.Handler()
	ctx := t.Context()
	g := &store.AssistantGoal{ID: "g", Mode: "team", State: "candidate", Integration: true, Winner: "n"}
	task := store.Task{ID: "main", Status: store.TaskIdle, Team: &store.Team{Role: store.TeamMain, Goal: g}}
	if err := st.CreateTask(ctx, task); err != nil {
		t.Fatal(err)
	}
	if err := st.SetCursor(ctx, "assistant", "main", task.ID); err != nil {
		t.Fatal(err)
	}
	get := func() string { return do(h, "GET", "/api/assistant", "", nil).Body.String() }
	if state := get(); !strings.Contains(state, `"integration_supported":true`) || !strings.Contains(state, `"can_start_topic":false`) {
		t.Fatal(state)
	}
	const url = "http://localhost/api/assistant/goals/g/integrate"
	const body = `{"winner":"n","receipt":{"version":"v1","entry":"settings","result":"reply","recovery":"retry"}}`
	for _, hdr := range []map[string]string{nil, {"X-Lifeagent-Admin": "1", "Origin": "http://localhost"}, {"X-Lifeagent-Admin": "1", "X-Forwarded-For": "127.0.0.1"}} {
		if w := do(h, "POST", url, body, hdr); w.Code != 403 && w.Code != 401 {
			t.Fatal(w.Code, w.Body.String())
		}
	}
	admin := map[string]string{"X-Lifeagent-Admin": "1"}
	for _, bad := range []string{strings.Replace(body, `"n"`, `"other"`, 1), strings.Replace(body, "retry", "", 1)} {
		if w := do(h, "POST", url, bad, admin); w.Code != 409 {
			t.Fatal(w.Code, w.Body.String())
		}
	}
	for _, want := range []int{204, 409} {
		if w := do(h, "POST", url, body, admin); w.Code != want {
			t.Fatal(w.Code, w.Body.String())
		}
	}
	if state := get(); !strings.Contains(state, `"state":"done"`) || !strings.Contains(state, `"recovery":"retry"`) || !strings.Contains(state, `"can_start_topic":true`) {
		t.Fatal(state)
	}
}
