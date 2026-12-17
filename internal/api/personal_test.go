package api

import (
	"context"
	"encoding/json"
	"testing"

	"github.com/yintamaa/life-agent/internal/store"
	"github.com/yintamaa/life-agent/pkg/todo"
)

func TestPersonalTasks(t *testing.T) {
	server, st, conn := setup(t)
	h := server.Handler()
	const path = "/api/personal-todos"
	const body = `{"id":"message:1","title":"交材料","source":"项目群"}`
	if do(h, "POST", path, body, nil).Code != 403 {
		t.Fatal("missing guard")
	}
	post := func(body string, want int) {
		t.Helper()
		res := do(h, "POST", path, body, map[string]string{"X-Lifeagent-Admin": "1"})
		if res.Code != want {
			t.Fatal(res)
		}
	}
	post(body, 204)
	post(body, 200)
	post(`{"id":"bad","title":" "}`, 400)
	ctx := context.Background()
	if err := st.CreateLinkedTask(ctx, store.Task{ID: "a", Status: store.TaskDone}, "message:1"); err != nil {
		t.Fatal(err)
	}
	read := func() todo.Item {
		t.Helper()
		var items []todo.Item
		res := do(h, "GET", path, "", nil)
		if json.Unmarshal(res.Body.Bytes(), &items) != nil || len(items) != 1 {
			t.Fatal(res.Body.String())
		}
		return items[0]
	}
	if v := read(); v.Done || len(v.Tasks) != 1 || v.Tasks[0].ID != "a" {
		t.Fatal(v)
	}
	const finish = `{"id":"message:1","title":"交材料","done":true,"revision":1}`
	post(finish, 204)
	post(finish, 409)
	if err := st.CreateLinkedTask(ctx, store.Task{ID: "b"}, "message:1"); err == nil {
		t.Fatal("accepted closed item")
	}
	if _, err := st.GetTask(ctx, "b"); err == nil {
		t.Fatal("orphan")
	}
	if v := read(); !v.Done || v.Source != "项目群" {
		t.Fatal(v)
	}
	post(`{"id":"message:1","title":"新标题","revision":2}`, 204)
	if v := read(); v.Done || v.Tasks[0].Status != "done" || conn.sends.Load() != 0 {
		t.Fatal(v)
	}
}
