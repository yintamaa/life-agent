package api

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/yintamaa/life-agent/internal/node"
	"github.com/yintamaa/life-agent/internal/store"
	"github.com/yintamaa/life-agent/internal/work"
	"github.com/yintamaa/life-agent/pkg/dialog"
)

func TestOutsideDialogueAcrossClients(t *testing.T) {
	server, database, _ := setup(t)
	server.Work = work.New(database)
	dir := t.TempDir()
	day := filepath.Join(dir, "sessions", "2026", "12", "21")
	if err := os.MkdirAll(day, 0700); err != nil {
		t.Fatal(err)
	}
	const id = "aaaaaaaa-1111-2222-3333-444444444444"
	sample := `{"type":"session_meta","payload":{"id":"` + id + `","cwd":"/demo","source":"cli"}}
{"type":"response_item","payload":{"type":"message","role":"assistant","content":[{"text":"配对成功"}]}}
`
	if err := os.WriteFile(filepath.Join(day, "rollout-demo-"+id+".jsonl"), []byte(sample), 0600); err != nil {
		t.Fatal(err)
	}
	local, err := node.New(node.Config{Name: "desk", DataDir: t.TempDir(), Outside: node.OutsideConfig{
		CodexDir: dir, ClaudeDir: t.TempDir(), AgyDir: t.TempDir(),
	}}, server.Work, "/bin/true")
	if err != nil {
		t.Fatal(err)
	}
	link := work.LocalLink{N: local}
	server.Work.Attach(link)
	defer server.Work.Wait()
	web, phone := server.Handler(), server.PhoneHandler()
	query := func(client string, status int) {
		t.Helper()
		req := httptest.NewRequest(http.MethodPost, "/api/outside/desk/search", strings.NewReader(`{"query":"配对"}`))
		response := httptest.NewRecorder()
		if client == "Web" {
			web.ServeHTTP(response, req)
		} else {
			req.Header.Set("User-Agent", client)
			phone(false, response, req)
		}
		if response.Code != status {
			t.Fatalf("%s %d %s", client, response.Code, response.Body)
		}
		if status == http.StatusOK {
			var page dialog.Page
			if json.Unmarshal(response.Body.Bytes(), &page) != nil || len(page.Hits) != 1 || page.Hits[0].ID != "codex:"+id || page.Hits[0].Text != "配对" {
				t.Fatal(response.Body.String())
			}
			hit := page.Hits[0]
			events, err := server.Work.OutsideEvents(t.Context(), hit.Node, hit.ID, hit.Seq-1)
			if err != nil || len(events) != 1 || events[0].Text != "配对成功" {
				t.Fatal(err, events)
			}
		}
	}
	query("Web", 409)
	ctx, cancel := context.WithCancel(t.Context())
	stopped := make(chan struct{})
	go func() { defer close(stopped); local.WatchOutside(ctx) }()
	defer func() { cancel(); <-stopped }()
	deadline := time.Now().Add(3 * time.Second)
	for len(server.Work.Outside()) == 0 && time.Now().Before(deadline) {
		time.Sleep(10 * time.Millisecond)
	}
	for _, client := range []string{"Web", "LifeAgentAndroid/0.3.4", "LifeAgentIOS/0.1.0"} {
		query(client, 200)
	}
	server.Work.Detach(link)
	query("Web", 409)
}

func TestSessionSearchAcrossClients(t *testing.T) {
	server, database, _ := setup(t)
	server.Work = work.New(database)
	ctx := t.Context()
	appendEvent := func(id, kind, text string) {
		t.Helper()
		if _, err := database.AppendTaskEvent(ctx, id, kind, map[string]string{"text": text, "input": "不可检索"}, time.UnixMilli(456)); err != nil {
			t.Fatal(err)
		}
	}
	for _, runtime := range []string{"codex", "claude-code", "agy", "t3", "traecli"} {
		if err := database.CreateTask(ctx, store.Task{ID: runtime, Title: "旧会话", Runtime: runtime, Status: store.TaskDone}); err != nil {
			t.Fatal(err)
		}
		appendEvent(runtime, "text", "第九条结果")
		appendEvent(runtime, "result", "第九条结果")
		for _, kind := range []string{"thinking", "tool", "tool_result", "approval", "log"} {
			appendEvent(runtime, kind, "不可检索")
		}
	}
	if err := database.CreateTask(ctx, store.Task{ID: "main", Team: &store.Team{Role: store.TeamMain}}); err != nil {
		t.Fatal(err)
	}
	appendEvent("main", "result", "答复\n```xiaoci\n[\"不可检索\"]\n```")
	appendEvent("main", "text", "不可检索")
	if err := database.CreateTask(ctx, store.Task{ID: "sub", ParentID: "lead", Team: &store.Team{Role: store.TeamSub}}); err != nil {
		t.Fatal(err)
	}
	for index := range 35 {
		appendEvent("sub", "user", fmt.Sprintf("第九条要求 %d", index))
	}
	web, phone := server.Handler(), server.PhoneHandler()
	for _, client := range []string{"Web", "LifeAgentAndroid/0.3.4", "LifeAgentIOS/0.1.0"} {
		t.Run(client, func(t *testing.T) {
			request := func(search dialog.Search, status int) dialog.Page {
				t.Helper()
				body, _ := json.Marshal(search)
				req := httptest.NewRequest(http.MethodPost, "/api/tasks/search", strings.NewReader(string(body)))
				req.Header.Set("User-Agent", client)
				response := httptest.NewRecorder()
				if client == "Web" {
					web.ServeHTTP(response, req)
				} else {
					phone(false, response, req)
				}
				var page dialog.Page
				if response.Code != status || response.Header().Get("Cache-Control") != "no-store" ||
					(status == 200 && json.Unmarshal(response.Body.Bytes(), &page) != nil) || strings.Contains(response.Body.String(), "不可检索") {
					t.Fatalf("%d %s", response.Code, response.Body)
				}
				return page
			}
			request(dialog.Search{}, 400)
			if page := request(dialog.Search{Query: "不可检索"}, 200); len(page.Hits) != 0 {
				t.Fatal(page)
			}
			if page := request(dialog.Search{Query: "答复"}, 200); len(page.Hits) != 1 || page.Hits[0].Role != "main" {
				t.Fatal(page)
			}
			first := request(dialog.Search{Query: "第九条"}, 200)
			if first.Next == nil || len(first.Hits) != dialog.PageSize {
				t.Fatal(first)
			}
			second := request(dialog.Search{Query: "第九条", Before: first.Next}, 200)
			unique := map[dialog.Cursor]bool{}
			for _, hit := range append(first.Hits, second.Hits...) {
				if hit.Text != "第九条" || (hit.ID == "sub" && hit.ParentID != "lead") || (hit.ID != "sub" && hit.Seq != 2) {
					t.Fatal(hit)
				}
				unique[hit.Cursor] = true
			}
			if len(unique) != 40 || len(second.Hits) != 10 || second.Next != nil {
				t.Fatal(second)
			}
		})
	}
}
