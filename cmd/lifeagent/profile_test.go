package main

import (
	"bytes"
	"encoding/json"
	"errors"
	"net"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"syscall"
	"testing"

	"github.com/yintamaa/life-agent/internal/api"
	"github.com/yintamaa/life-agent/internal/config"
	"github.com/yintamaa/life-agent/internal/node"
	"github.com/yintamaa/life-agent/internal/store"
	"github.com/yintamaa/life-agent/internal/triage"
	"github.com/yintamaa/life-agent/internal/work"
)

func blankStart(t *testing.T) (string, []byte) {
	t.Helper()
	root, err := filepath.Abs("../..")
	if err != nil {
		t.Fatal(err)
	}
	example, err := os.ReadFile(filepath.Join(root, "config.example.yaml"))
	if err != nil {
		t.Fatal(err)
	}
	t.Chdir(t.TempDir())
	t.Setenv("HOME", t.TempDir())
	if err = os.WriteFile("config.example.yaml", example, 0600); err != nil {
		t.Fatal(err)
	}
	if err = prepare("", ""); err != nil {
		t.Fatal(err)
	}
	return root, example
}

func addToolPath(t *testing.T) {
	t.Helper()
	// Only test path resolution here. No CLI invocation.
	exe, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	dir := t.TempDir()
	if err = os.Symlink(exe, filepath.Join(dir, "codex")); err != nil {
		t.Fatal(err)
	}
	t.Setenv("PATH", dir+string(os.PathListSeparator)+os.Getenv("PATH"))
}

func TestProfileRecovery(t *testing.T) {
	root, example := blankStart(t)
	addToolPath(t)
	var err error
	for _, args := range [][2]string{{"codex", ""}, {"", root}, {"bad", root}, {"codex", filepath.Join(root, "cmd")}} {
		if _, err := profilePath(args[0], args[1]); err == nil {
			t.Fatal("accepted", args)
		}
	}
	if _, err := os.Stat("data"); !os.IsNotExist(err) {
		t.Fatal("partial setup")
	}
	if err = os.Symlink(t.TempDir(), "data"); err != nil {
		t.Fatal(err)
	}
	if _, err = profilePath("codex", root); err == nil {
		t.Fatal("followed linked data directory")
	}
	if err = os.Remove("data"); err != nil {
		t.Fatal(err)
	}
	path, err := profilePath("codex", root)
	if err != nil {
		t.Fatal(err)
	}
	if again, err := profilePath("codex", root); err != nil || again != path {
		t.Fatal("retry", err)
	}
	cfg, err := config.Load(path)
	if err != nil {
		t.Fatal(err)
	}
	if cfg.DataDir != filepath.Dir(path) || !cfg.Node.Enabled || !cfg.Node.Codex.Enabled ||
		cfg.Node.Claude.Enabled || cfg.Node.Agy.Enabled || !defaultLocalOutside(cfg.Node.Outside) ||
		len(cfg.Node.Workspaces) != 1 || !cfg.Node.Workspaces[0].Worktree || cfg.Listen != "127.0.0.1:7791" {
		t.Fatal("unexpected scope")
	}
	if b, err := os.ReadFile("config.yaml"); err != nil || !bytes.Equal(b, example) {
		t.Fatal("original changed")
	}
	for _, file := range []string{path, "config.yaml"} {
		if err = os.WriteFile(file, []byte("# edited"), 0600); err != nil {
			t.Fatal(err)
		}
		if _, err = profilePath("codex", root); err == nil {
			t.Fatal("accepted custom config")
		}
		if b, err := os.ReadFile(file); err != nil || string(b) != "# edited" {
			t.Fatal("overwritten")
		}
		if file == path {
			if err = os.Remove(path); err != nil {
				t.Fatal(err)
			}
		}
	}
}

func TestProfileKeepsPreviousLimit(t *testing.T) {
	root, _ := blankStart(t)
	addToolPath(t)
	path, err := profilePath("codex", root)
	if err != nil {
		t.Fatal(err)
	}
	generated, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	previous := bytes.Replace(generated, []byte("max_concurrent: 20\n"), []byte("max_concurrent: 2\n"), 1)
	if err := os.WriteFile(path, previous, 0600); err != nil {
		t.Fatal(err)
	}
	if again, err := profilePath("codex", root); err != nil || again != path {
		t.Fatal("cannot reopen previous project", again, err)
	}
	if saved, err := os.ReadFile(path); err != nil || !bytes.Equal(saved, previous) {
		t.Fatal("changed previous configuration", err)
	}
}

func TestProfileLocalCodex(t *testing.T) {
	if os.Getenv("LIFEAGENT_TEST_LOCAL_CODEX") != "1" {
		t.Skip("opt in to local codex --version and login status")
	}
	// blankStart isolates the install, including HOME. Check the signed-out
	// case first, then recheck using the CLI's original configuration.
	codexHome := os.Getenv("CODEX_HOME")
	if codexHome == "" {
		home, err := os.UserHomeDir()
		if err != nil {
			t.Fatal(err)
		}
		codexHome = filepath.Join(home, ".codex")
	}
	root, _ := blankStart(t)
	t.Setenv("CODEX_HOME", t.TempDir())
	path, err := profilePath("codex", root)
	if err != nil {
		t.Fatal(err)
	}
	cfg, err := config.Load(path)
	if err != nil {
		t.Fatal(err)
	}
	tri, err := triage.New(cfg.Triage)
	if err != nil {
		t.Fatal(err)
	}
	st, err := store.Open(filepath.Join(cfg.DataDir, "lifeagent.db"), tri)
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	m := work.New(st)
	defer m.Wait()
	m.Presets, m.Assistant = cfg.Agents, cfg.Assistant
	cfg.Node.DataDir = filepath.Join(cfg.DataDir, "node")
	n, err := node.New(cfg.Node.Config, m, "lifeagent")
	if err != nil {
		t.Fatal(err)
	}
	srv := api.NewServer(st, nil, nil, nil)
	srv.Work = m
	handler := srv.Handler()
	get := func(path string, out any) {
		t.Helper()
		req := httptest.NewRequest("GET", path, nil)
		req.RemoteAddr = "127.0.0.1:5555"
		response := httptest.NewRecorder()
		handler.ServeHTTP(response, req)
		if response.Code != 200 {
			t.Fatalf("%s returned %d", path, response.Code)
		}
		if err := json.Unmarshal(response.Body.Bytes(), out); err != nil {
			t.Fatal(err)
		}
	}
	var nodes []work.NodeStatus
	get("/api/nodes", &nodes)
	if len(nodes) != 0 {
		t.Fatal("unexpected node before attach")
	}
	m.Attach(work.LocalLink{N: n})
	get("/api/nodes", &nodes)
	if len(nodes) != 1 || !nodes[0].Online || nodes[0].Info == nil || len(nodes[0].Info.Workspaces) != 1 || nodes[0].Info.Workspaces[0].Path != root {
		t.Fatal("node unavailable")
	}
	var agents []work.AgentStatus
	get("/api/agents", &agents)
	if len(agents) != 1 || agents[0].Available || agents[0].Name != cfg.Assistant.Agent {
		t.Fatal("a fresh Codex home should require login")
	}
	t.Setenv("CODEX_HOME", codexHome)
	if _, err := n.ChangeTool(t.Context(), "", "", "refresh", ""); err != nil {
		t.Fatal(err)
	}
	get("/api/agents", &agents)
	if len(agents) != 1 || !agents[0].Available || agents[0].Name != cfg.Assistant.Agent {
		t.Fatalf("availability: %+v", agents)
	}
	t.Log("available", agents[0].Name, n.Info(t.Context()).Runtimes[0].Version)
}

func TestProfilePortRecovery(t *testing.T) {
	root, original := blankStart(t)
	addToolPath(t)
	path, err := profilePath("codex", root)
	if err != nil {
		t.Fatal(err)
	}
	busy := &net.OpError{Op: "listen", Net: "tcp", Err: syscall.EADDRINUSE}
	msg := listenError(busy, "127.0.0.1:7791", path, true)
	if !errors.Is(msg, syscall.EADDRINUSE) {
		t.Fatal(msg)
	}
	for _, part := range []string{"自己的原工作台", "其他程序或来源不明", "不要停止它", "不要改默认 config.yaml", "核对独立配置", "127.0.0.1:7790", "-config " + path} {
		if !strings.Contains(msg.Error(), part) {
			t.Fatal("missing", part)
		}
	}
	if listenError(syscall.EPERM, "127.0.0.1:7791", path, true) != syscall.EPERM {
		t.Fatal("misreported permission failure")
	}
	if msg := listenError(busy, "127.0.0.1:7791", "config.yaml", false); strings.Contains(msg.Error(), "-config config.yaml") {
		t.Fatal(msg)
	}
	data, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	updated := bytes.Replace(data, []byte("listen: 127.0.0.1:7791"), []byte("listen: 127.0.0.1:7790"), 1)
	if err = os.WriteFile(path, updated, 0600); err != nil {
		t.Fatal(err)
	}
	if _, err = profilePath("codex", root); err == nil {
		t.Fatal("replaced edited profile")
	}
	cfg, err := config.Load(path)
	if err != nil {
		t.Fatal(err)
	}
	if cfg.Listen != "127.0.0.1:7790" || !cfg.Node.Codex.Enabled || cfg.Node.Workspaces[0].Path != root || !defaultLocalOutside(cfg.Node.Outside) {
		t.Fatal("wrong recovery scope")
	}
	if b, err := os.ReadFile("config.yaml"); err != nil || !bytes.Equal(b, original) {
		t.Fatal("default changed")
	}
}

func TestNativeMainProfiles(t *testing.T) {
	root, _ := blankStart(t)
	dir := t.TempDir()
	exe, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	t.Setenv("PATH", dir+string(os.PathListSeparator)+os.Getenv("PATH"))
	for _, tc := range []struct{ tool, model string }{{"t3", "chosen"}, {"traecli", ""}} {
		if err := os.Symlink(exe, filepath.Join(dir, tc.tool)); err != nil {
			t.Fatal(err)
		}
		path, err := profileWithModel(tc.tool, root, tc.model)
		if err != nil {
			t.Fatal(err)
		}
		c, err := config.Load(path)
		if err != nil || len(c.Agents) != 1 || c.Agents[0].Runtime != tc.tool || c.Assistant.Agent != "xiaoci" || !defaultLocalOutside(c.Node.Outside) || !c.Node.Workspaces[0].Worktree ||
			c.Node.T3.Enabled != (tc.tool == "t3") || c.Node.Trae.Enabled != (tc.tool == "traecli") || c.Node.T3.Model != tc.model {
			t.Fatal("unexpected profile", err)
		}
		now, err := os.ReadFile(path)
		if err != nil {
			t.Fatal(err)
		}
		before, _, ok := bytes.Cut(now, []byte("\nagents:\n"))
		if !ok {
			t.Fatal("no preset")
		}
		original := append(bytes.Clone(before), '\n')
		if err := os.WriteFile(path, original, 0600); err != nil {
			t.Fatal(err)
		}
		for range 2 {
			next, err := profileWithModel(tc.tool, root, tc.model)
			if err != nil || next == path || filepath.Dir(next) != filepath.Dir(path) {
				t.Fatal(next, err)
			}
			old, _ := os.ReadFile(path)
			updated, _ := os.ReadFile(next)
			if !bytes.Equal(old, original) || !bytes.Equal(now, updated) {
				t.Fatal("legacy data lost")
			}
		}
	}
}
