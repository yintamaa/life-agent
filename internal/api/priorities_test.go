package api

import (
	"encoding/json"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/yintamaa/life-agent/internal/store"
	"github.com/yintamaa/life-agent/pkg/channel"
	"github.com/yintamaa/life-agent/pkg/todo"
)

func TestPriorityAPI(t *testing.T) {
	server, _, conn := setup(t)
	handler := server.Handler()
	admin := map[string]string{"X-Lifeagent-Admin": "1"}
	const target = "/api/priorities"
	response := do(handler, "GET", target, "", nil)
	if response.Code != 200 || response.Header().Get("Cache-Control") != "no-store" {
		t.Fatal(response)
	}
	body := `{"id":"unknown","revision":1,"state":"done"}`
	if response := do(handler, "POST", target, body, nil); response.Code != 403 {
		t.Fatal(response)
	}
	if response := do(handler, "POST", target, body, admin); response.Code != 409 {
		t.Fatal(response)
	}
	if response := do(handler, "POST", target, `{"id":"unknown","revision":1,"state":"send"}`, admin); response.Code != 400 {
		t.Fatal(response)
	}
	if conn.sends.Load() != 0 {
		t.Fatal("unexpected send")
	}
}

func TestDailyBriefAcrossClients(t *testing.T) {
	for _, client := range []string{"web", "android", "ios"} {
		t.Run(client, func(t *testing.T) {
			server, db, conn := setup(t)
			handler, phone := server.Handler(), server.PhoneHandler()
			call := func(path, body string, manage bool, want int) string {
				t.Helper()
				method := "GET"
				if body != "" {
					method = "POST"
				}
				request := httptest.NewRequest(method, "http://localhost"+path, strings.NewReader(body))
				request.RemoteAddr = "127.0.0.1:4321"
				request.Header.Set("X-Lifeagent-Admin", "1")
				request.Header.Set("Sec-Fetch-Site", "same-origin")
				response := httptest.NewRecorder()
				if client == "web" {
					if !manage {
						request.Host = "remote.example"
					}
					handler.ServeHTTP(response, request)
				} else {
					if client == "ios" {
						request.Header.Set("User-Agent", "LifeAgentIOS/0.1")
					}
					phone(manage, response, request)
				}
				if response.Code != want {
					t.Fatalf("%s %s got %d %s", client, path, response.Code, response.Body.String())
				}
				return response.Body.String()
			}
			const priorities = "/api/priorities"
			const personal = "/api/personal-todos"
			const capture = priorities + "/capture"
			brief := func(enabled bool, count int) []store.PriorityRow {
				t.Helper()
				var result struct {
					Items []store.PriorityRow `json:"items"`
					Auto  bool                `json:"auto_todo"`
				}
				if err := json.Unmarshal([]byte(call(priorities+"?view=today", "", true, 200)), &result); err != nil || len(result.Items) != count || result.Auto != enabled {
					t.Fatal(result, err)
				}
				return result.Items
			}
			add := func(id, text string) {
				t.Helper()
				if err := db.IngestMessages(t.Context(), []channel.Message{{ID: id, ConversationID: "x:c", Source: "x", Type: "text", Text: text, SentAt: time.Now()}}); err != nil {
					t.Fatal(err)
				}
			}
			brief(true, 0)
			call(personal, `{"id":"manual","title":"整理票据","due":"2020-01-01"}`, true, 204)
			add("x:two", "紧急，请确认上线时间")
			items := brief(true, 2)
			if !items[0].Personal || !items[1].Automatic || items[1].Rank != 1 || items[1].Advice != "decide" {
				t.Fatal(items)
			}
			checkSummary := func(urgent int) {
				t.Helper()
				raw := call(priorities+"?view=reminder", "", true, 200)
				var result struct {
					NextDay     int64          `json:"next_day"`
					AttentionAt int64          `json:"attention_at"`
					Summary     map[string]int `json:"summary"`
				}
				if err := json.Unmarshal([]byte(raw), &result); err != nil || result.Summary["late"] != 1 || result.Summary["urgent"] != urgent || result.NextDay <= time.Now().UnixMilli() || strings.Contains(raw, "上线") || strings.Contains(raw, "票据") || strings.Contains(raw, "items") {
					t.Fatal(raw, err)
				}
				if (result.AttentionAt != 0) != (urgent != 0) || result.AttentionAt > time.Now().UnixMilli() || strings.Contains(raw, "x:two") {
					t.Fatal(raw)
				}
			}
			checkSummary(1)
			call(priorities, `{"id":"x:two","state":"ignored","revision":1}`, true, 204)
			checkSummary(0)
			var todos []todo.Item
			if err := json.Unmarshal([]byte(call(personal, "", true, 200)), &todos); err != nil || len(todos) != 2 || todos[1].Capture == nil || todos[1].Capture.State != "ignored" {
				t.Fatal(todos, err)
			}
			call(priorities, `{"id":"x:two","state":"open","revision":2}`, true, 204)
			call(personal, `{"id":"message:x:two","title":"已修改","revision":1,"done":true}`, true, 409)
			call(personal, `{"id":"message:x:two","title":"已修改","revision":3,"done":true}`, true, 204)
			items = brief(true, 2)
			if items[1].State != "done" || items[1].Title != "已修改" {
				t.Fatal(items)
			}
			call(capture, `{"enabled":false}`, false, 403)
			call(capture, `{}`, true, 400)
			brief(true, 2)
			call(capture, `{"enabled":false}`, true, 204)
			add("x:three", "请帮忙发一下评审文档")
			items = brief(false, 3)
			index := slices.IndexFunc(items, func(row store.PriorityRow) bool { return row.ID == "x:three" })
			if index < 0 || items[index].Automatic || items[index].TodoID != "" {
				t.Fatal(items)
			}
			call(personal, `{"id":"message:x:three","title":"评审文档","conversation":"x:c"}`, true, 204)
			call(capture, `{"enabled":true}`, true, 204)
			brief(true, 3)
			if conn.sends.Load() != 0 {
				t.Fatal("unexpected send")
			}
		})
	}
}
