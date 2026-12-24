package api

import (
	"context"
	"encoding/json"
	"errors"
	"net"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"

	"github.com/yintamaa/life-agent/internal/node"
	"github.com/yintamaa/life-agent/internal/work"
	"github.com/yintamaa/life-agent/pkg/workspace"
)

func TestWorkspaceRegistrationIsLocal(t *testing.T) {
	server, db, _ := setup(t)
	server.Auth = NewAuthenticator(AuthConfig{})
	server.Work = work.New(db)
	t.Cleanup(server.Work.Wait)
	t.Setenv("HOME", t.TempDir())
	t.Setenv("PATH", t.TempDir())
	cfg := node.Config{Name: "local", DataDir: t.TempDir(), Workspaces: []node.Workspace{{Name: "original", Path: t.TempDir()}}}
	n, err := node.New(cfg, nil, "")
	if err != nil {
		t.Fatal(err)
	}
	link := work.LocalLink{N: n}
	server.Work.Attach(link)
	web, phone := server.Handler(), server.PhoneHandler()
	call := func(client, body string, want int) string {
		t.Helper()
		method, path := "GET", "/api/nodes"
		if body != "" {
			method, path = "POST", "/api/nodes/workspaces"
		}
		r := httptest.NewRequest(method, "http://localhost:7788"+path, strings.NewReader(body))
		r.RemoteAddr = "127.0.0.1:19999"
		r.Header.Set("Origin", "http://localhost:7788")
		r.Header.Set("Sec-Fetch-Site", "same-origin")
		r.Header.Set("X-Lifeagent-Admin", "1")
		w := httptest.NewRecorder()
		switch client {
		case "android", "ios", "phone-read":
			if client == "ios" {
				r.Header.Set("User-Agent", "LifeAgentIOS/0.1")
			}
			phone(client != "phone-read", w, r)
		default:
			if client == "proxy" {
				r.Header.Set("Forwarded", "for=127.0.0.1")
			}
			if client == "cross" {
				r.Header.Set("Origin", "http://other.invalid")
			}
			if client == "anonymous" {
				r.Header.Del("X-Lifeagent-Admin")
			}
			if client == "no-origin" {
				r.Header.Del("Origin")
			}
			web.ServeHTTP(w, r)
		}
		if w.Code != want {
			t.Fatalf("%s %d, want %d %s", client, w.Code, want, w.Body.String())
		}
		return w.Body.String()
	}
	folder, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	body := func(action, name, path string) string {
		data, _ := json.Marshal(map[string]any{"node": "local", "name": name, "action": action, "path": path, "worktree": false})
		return string(data)
	}
	add := body("add", "second", folder)
	if !strings.Contains(call("web", "", 200), `"workspace_access":"restart"`) {
		t.Fatal("old node did not require upgrade")
	}
	call("web", add, 409)
	// A Hub-only upgrade may prepare a local draft. It must not tell the
	// old node, an Agent or a phone that the executor can run it already.
	server.WorkspaceRegistry = node.NewWorkspaceRegistry("local", cfg.DataDir)
	saved, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	next := strings.Replace(body("add", "later", saved), "{", `{"after_restart":true,`, 1)
	call("web", add, 409)
	call("android", next, 403)
	call("ios", next, 403)
	call("web", next, 200)
	call("web", next, 200)
	if raw := call("web", "", 200); !strings.Contains(raw, `"workspace_restart":true`) || !strings.Contains(raw, `"pending_workspaces":[{"name":"later"`) {
		t.Fatal("pending registration missing", raw)
	}
	// Compare decoded paths. In JSON a Windows separator takes two bytes.
	checkMobile := func(active bool) {
		t.Helper()
		for _, client := range []string{"android", "ios", "phone-read"} {
			var nodes []work.NodeStatus
			raw := call(client, "", 200)
			if err := json.Unmarshal([]byte(raw), &nodes); err != nil || len(nodes) != 1 || nodes[0].Info == nil ||
				strings.Contains(raw, "pending_workspaces") || strings.Contains(raw, "workspace_access") {
				t.Fatalf("%s: unexpected mobile response %s", client, raw)
			}
			found := false
			for _, project := range nodes[0].Info.Workspaces {
				if project.Name == "later" && project.Path == saved {
					found = true
				}
			}
			if found != active {
				t.Fatalf("%s: active folder %v, expected %v", client, found, active)
			}
		}
	}
	if len(n.Info(t.Context()).Workspaces) != 1 {
		t.Fatal("unavailable registration advertised")
	}
	checkMobile(false)
	c, err := node.NewLocalClient(n, filepath.Join(cfg.DataDir, "private"), func(context.Context) (net.Conn, error) { return nil, errors.New("offline") })
	if err != nil {
		t.Fatal(err)
	}
	defer c.Close()
	if raw := call("web", "", 200); !strings.Contains(raw, "workspace_access") || strings.Contains(raw, "pending_workspaces") {
		t.Fatal("registration not activated")
	}
	call("web", next, 409)
	checkMobile(true)
	for _, client := range []string{"android", "ios", "phone-read", "anonymous", "cross", "proxy", "no-origin"} {
		for _, op := range []string{"add", "inspect", "pick"} {
			want := 403
			if client == "proxy" {
				want = 401
			}
			call(client, body(op, "second", folder), want)
		}
	}
	call("web", strings.Replace(add, `"local"`, `"remote"`, 1), 403)
	call("web", strings.Replace(add, `,"worktree":false`, "", 1), 400)
	call("web", strings.Replace(add, `"worktree":false`, `"worktree":null`, 1), 400)
	call("web", strings.Replace(add, `"local"`, `"local","local_tools":{}`, 1), 400)
	call("web", body("inspect", "", "/"), 400)
	call("web", body("add", "original", folder), 409)
	call("web", body("add", "../bad", folder), 409)
	var preview workspace.Project
	if err := json.Unmarshal([]byte(call("web", body("inspect", "", folder), 200)), &preview); err != nil || preview.Path != folder {
		t.Fatal(preview, err)
	}
	if len(n.Info(t.Context()).Workspaces) != 2 {
		t.Fatal("preview changed workspaces")
	}
	if strings.Contains(call("web", add, 200), "local_workspaces") {
		t.Fatal("internal capability in registration response")
	}
	call("web", add, 200)
	call("web", body("add", "third", folder), 409)
	for _, client := range []string{"web", "android", "ios", "phone-read"} {
		raw := call(client, "", 200)
		if strings.Contains(raw, "local_workspaces") || strings.Contains(raw, "workspace_access") != (client == "web") || strings.Count(raw, `"name":"second"`) != 1 {
			t.Fatal(client, raw)
		}
	}
	if tasks, err := db.TasksByOrigin(t.Context(), "", 10, ""); err != nil || len(tasks) != 0 {
		t.Fatal("registering a workspace submitted a task", err)
	}
}
