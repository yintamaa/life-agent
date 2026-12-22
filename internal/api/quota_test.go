package api

import (
	"encoding/json"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/yintamaa/life-agent/internal/node"
	"github.com/yintamaa/life-agent/internal/work"
	"github.com/yintamaa/life-agent/pkg/agent"
)

func TestQuotaAcrossClients(t *testing.T) {
	server, db, connector := setup(t)
	server.Auth = NewAuthenticator(AuthConfig{})
	h := server.Handler()
	phone := server.PhoneHandler()
	const index = "/api/usage/quota"
	const query = index + "?node=local&runtime=codex"
	request := func(client, method, path string, want int) string {
		t.Helper()
		r := httptest.NewRequest(method, "http://localhost:7788"+path, nil)
		r.RemoteAddr = "127.0.0.1:1234"
		if client == "untrusted" {
			r.RemoteAddr = "192.0.2.1:1234"
		}
		if client == "cross-site" {
			r.Header.Set("Sec-Fetch-Site", "cross-site")
		}
		if client == "prefetch" {
			r.Header.Set("Sec-Purpose", "prefetch")
		}
		if client == "link" {
			r.Header.Set("Sec-Fetch-Dest", "document")
		}
		w := httptest.NewRecorder()
		if strings.HasPrefix(client, "LifeAgent") {
			r.Header.Set("User-Agent", client)
			phone(false, w, r)
		} else {
			h.ServeHTTP(w, r)
		}
		if w.Code != want || want == 200 && w.Header().Get("Cache-Control") != "no-store" ||
			strings.Contains(w.Body.String(), "private") || strings.Contains(w.Body.String(), "accountId") {
			t.Fatalf("%s %s got %d %s", client, path, w.Code, w.Body.String())
		}
		return w.Body.String()
	}
	request("web", "GET", index, 503)
	server.Work = work.New(db)
	dir := t.TempDir()
	t.Setenv("HOME", dir)
	t.Setenv("PATH", dir)
	bin := filepath.Join(dir, "codex")
	if err := os.WriteFile(bin, []byte(`#!/bin/sh
case "$*" in
  --version) echo 'codex-cli 0.179.0';;
  'login status') exit 0;;
  app-server)
    echo query >> "$0.queries"
    read -r init; echo '{"id":1,"result":{}}'
    read -r ready; read -r query
    case "$query" in *account/rateLimits/read*) ;; *) exit 1;; esac
    if [ -f "$0.fail" ]; then echo '{"id":2,"error":{"message":"private"}}'; exit; fi
    echo '{"id":2,"result":{"accountId":"private","rateLimits":{"planType":"pro","primary":{"usedPercent":100,"windowDurationMins":300}}}}';;
  *) echo unexpected >> "$0.queries"; exit 1;;
esac
`), 0700); err != nil {
		t.Fatal(err)
	}
	n, err := node.New(node.Config{Name: "local", DataDir: dir, Codex: node.RuntimeConfig{Enabled: true, Path: bin},
		Workspaces: []node.Workspace{{Name: "private", Path: t.TempDir()}}}, server.Work, "")
	if err != nil {
		t.Fatal(err)
	}
	server.Work.Attach(work.LocalLink{N: n})
	defer server.Work.Wait()
	request("untrusted", "GET", query, 401)
	request("cross-site", "GET", query, 403)
	request("prefetch", "GET", query, 403)
	request("link", "GET", query, 403)
	request("web", "GET", query+"&x=%zz", 400)
	request("web", "GET", query+"&path=private", 400)
	request("web", "GET", query+"&runtime=agy", 400)
	request("web", "GET", index+"?node=local&runtime=other", 400)
	request("web", "HEAD", query, 200)
	for _, client := range []string{"web", "LifeAgentAndroid/0.4.1", "LifeAgentIOS/0.2.1"} {
		var targets []work.QuotaTarget
		if err := json.Unmarshal([]byte(request(client, "GET", index, 200)), &targets); err != nil || len(targets) != 5 ||
			targets[0].Runtime != "codex" || targets[0].Status != "ready" {
			t.Fatal(targets, err)
		}
	}
	if _, err := os.Stat(bin + ".queries"); !os.IsNotExist(err) {
		t.Fatal("account read on list or unauthorized request")
	}
	for _, client := range []string{"web", "LifeAgentAndroid/0.4.1", "LifeAgentIOS/0.2.1"} {
		if err := os.WriteFile(bin+".fail", nil, 0600); err != nil {
			t.Fatal(err)
		}
		if !strings.Contains(request(client, "GET", query, 200), `"status":"failed"`) {
			t.Fatal(client)
		}
		if client != "web" {
			cached := request(client, "GET", index, 200)
			if !strings.Contains(cached, `"result":{"runtime":"codex"`) || !strings.Contains(cached, `"at":`) || !strings.Contains(cached, `"status":"failed"`) {
				t.Fatal(cached)
			}
		}
		if err := os.Remove(bin + ".fail"); err != nil {
			t.Fatal(err)
		}
		var q agent.Quota
		if err := json.Unmarshal([]byte(request(client, "GET", query, 200)), &q); err != nil || q.Status != "ok" || len(q.Windows) != 1 ||
			q.Windows[0].Remaining == nil || *q.Windows[0].Remaining != 0 || q.Plan != "Pro" {
			t.Fatal(client, q, err)
		}
	}
	got, err := os.ReadFile(bin + ".queries")
	if err != nil || string(got) != strings.Repeat("query\n", 6) || connector.sends.Load() != 0 {
		t.Fatal(err, string(got))
	}
	if !strings.Contains(request("web", "GET", "/api/usage", 200), `"rows":[]`) {
		t.Fatal("account probes added token usage")
	}
}
