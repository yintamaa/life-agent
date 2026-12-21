package api

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/yintamaa/life-agent/internal/store"
	"github.com/yintamaa/life-agent/internal/work"
	"github.com/yintamaa/life-agent/pkg/agent"
)

func TestUsageAcrossClients(t *testing.T) {
	server, database, connector := setup(t)
	web := server.Handler()
	if response := do(web, "GET", "/api/usage", "", nil); response.Code != 503 {
		t.Fatal(response.Code)
	}
	server.Work = work.New(database)
	ctx := t.Context()
	task := store.Task{ID: "private-id", Title: "private-title", Runtime: "codex", Model: "current", Node: "desk", Workspace: "repo", Status: store.TaskDone}
	if err := database.CreateTask(ctx, task); err != nil {
		t.Fatal(err)
	}
	now := time.Now().Add(-time.Minute)
	appendEvent := func(kind string, event any, at time.Time) {
		t.Helper()
		if _, err := database.AppendTaskEvent(ctx, task.ID, kind, event, at); err != nil {
			t.Fatal(err)
		}
	}
	legacy := map[string]string{"text": "private-answer", "input": `{"input_tokens":12,"cached_input_tokens":8,"output_tokens":3}`}
	appendEvent("tool", legacy, now)
	appendEvent("result", legacy, now.AddDate(0, 0, -31))
	appendEvent("result", legacy, now)
	appendEvent("result", agent.Event{InputTokens: 900}, now)
	appendEvent("result", agent.Event{Runtime: "agy", Model: "earlier"}, now)
	appendEvent("usage", agent.Event{Runtime: "codex", Model: "other", Usage: &agent.TokenUsage{Input: 4, Output: 2}}, now)
	events := do(web, "GET", "/api/tasks/private-id/events", "", nil)
	if events.Code != 200 || strings.Count(events.Body.String(), `"usage":{`) != 3 {
		t.Fatal(events.Body.String())
	}
	receipt := store.TaskReceipt{Cursor: &store.NodeCursor{Node: task.Node, Key: "receipt", Seq: 1}, TaskID: task.ID, At: now,
		Type: "result", Payload: agent.Event{Runtime: "claude-code", Model: "one", Text: "private-text", CostUSD: 0.15,
			Usage: &agent.TokenUsage{Input: 11, Output: 1, CacheWrite: 7}, Input: legacy["input"]}}
	for _, expected := range []bool{true, false} {
		if ok, err := database.CommitReceipt(ctx, receipt); err != nil || ok != expected {
			t.Fatal(ok, err)
		}
	}
	phone := server.PhoneHandler()
	for _, client := range []string{"web", "LifeAgentAndroid/0.3.4", "LifeAgentIOS/0.1.0"} {
		request := httptest.NewRequest(http.MethodGet, "/api/usage", nil)
		request.Header.Set("User-Agent", client)
		response := httptest.NewRecorder()
		if client == "web" {
			web.ServeHTTP(response, request)
		} else {
			phone(false, response, request)
		}
		var report agent.UsageReport
		if response.Code != 200 || response.Header().Get("Cache-Control") != "no-store" ||
			strings.Contains(response.Body.String(), "private") || strings.Contains(response.Body.String(), "current") ||
			json.Unmarshal(response.Body.Bytes(), &report) != nil || len(report.Days) != 30 || len(report.Rows) != 4 {
			t.Fatal(client, response.Code, response.Body.String())
		}
		var total agent.UsageBucket
		for _, row := range report.Rows {
			total.Add(row.TokenUsage)
			total.Records += row.Records
			total.Reported += row.Reported
			total.Priced += row.Priced
			total.CostUSD += row.CostUSD
		}
		if total.Records != 5 || total.Reported != 3 || total.Total() != 33 || total.CacheRead != 8 || total.CacheWrite != 7 ||
			total.Priced != 1 || total.CostUSD != .15 {
			t.Fatal(client, total)
		}
	}
	if connector.sends.Load() != 0 {
		t.Fatal("unexpected side effect")
	}
}
