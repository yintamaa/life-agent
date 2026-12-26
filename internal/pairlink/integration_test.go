package pairlink

import (
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/yintamaa/life-agent/internal/node"
	"github.com/yintamaa/life-agent/internal/store"
	"github.com/yintamaa/life-agent/internal/triage"
	"github.com/yintamaa/life-agent/internal/work"
)

func TestWorkspaceLabelDoesNotRenameTheHub(t *testing.T) {
	dir := t.TempDir()
	openHub := func(dir, name string) *Hub {
		s, err := open(dir, "hub")
		must(t, err)
		return &Hub{state: s, name: name}
	}
	host := "exampledeMac-mini.local"
	h := openHub(dir, host)
	scope := h.WorkspaceScope()
	if h.WorkspaceName() != "Mac mini" || h.name != host || h.data.Display != "" || len(scope) != 32 || strings.Contains(h.id.ID, scope) {
		t.Fatal("system label leaked or overwrote a public identity")
	}
	h.data.Display = "Studio.local"
	if h.WorkspaceName() != "Studio.local" || h.WorkspaceScope() != scope ||
		openHub(dir, "renamed").WorkspaceScope() != scope || openHub(t.TempDir(), host).WorkspaceScope() == scope {
		t.Fatal("label and identity must be independent")
	}
}

func TestEmbeddedDiscoveryStaysOnLocalHub(t *testing.T) {
	for _, localOnly := range []bool{true, false} {
		cfg := node.Config{Name: "desk", DataDir: t.TempDir(), Outside: node.OutsideConfig{
			Control: true, LocalOnly: localOnly, AgyDir: t.TempDir(), ClaudeDir: t.TempDir(), CodexDir: t.TempDir(),
		}}
		local, err := node.New(cfg, nil, "")
		must(t, err)
		n := &Node{cfg: cfg, local: local}
		for _, id := range []string{"local", "paired", "legacy", "local"} {
			rt, err := n.prepare(Peer{ID: id})
			must(t, err)
			const session = "agy:11111111-1111-1111-1111-111111111111"
			_, err = rt.n.OutsideEvents(session, 0)
			// A foreign Hub must be rejected before a live lease is even
			// considered. On the local Hub a missing lease still fails.
			controlErr := rt.n.ControlOutside(t.Context(), node.ControlRequest{ID: session, Action: "thread_effort"})
			if rt.Client != nil {
				must(t, rt.Close())
			}
			blocked := localOnly && id != "local"
			if err == nil || strings.Contains(err.Error(), "没有开启外部会话发现") != blocked {
				t.Fatalf("local_only=%t peer=%s: %v", localOnly, id, err)
			}
			if controlErr == nil || strings.Contains(controlErr.Error(), "未开启外部会话控制") != blocked {
				t.Fatalf("local_only=%t peer=%s control: %v", localOnly, id, controlErr)
			}
		}
	}
}

func must(t *testing.T, err error) {
	t.Helper()
	if err != nil {
		t.Fatal(err)
	}
}
func until(t *testing.T, f func() bool) {
	t.Helper()
	for end := time.Now().Add(6 * time.Second); time.Now().Before(end); time.Sleep(15 * time.Millisecond) {
		if f() {
			return
		}
	}
	t.Fatal("timeout")
}
func TestEmbeddedSourceKeepsWorkspaceOnFailureAndSwitchBack(t *testing.T) {
	ctx := t.Context()
	cfg := node.Config{Name: "local", DataDir: t.TempDir(), Outside: node.OutsideConfig{Disabled: true}}
	home, err := NewHub(ctx, cfg.DataDir, "laptop", nil)
	must(t, err)
	local, err := node.New(cfg, nil, "/bin/true")
	must(t, err)
	attached := false
	n, err := home.NewEmbedded(cfg, "/bin/true", local, func(on bool) { attached = on })
	must(t, err)
	defer n.Close()
	tri, _ := triage.New(triage.Config{})
	db, err := store.Open(filepath.Join(t.TempDir(), "studio.db"), tri)
	must(t, err)
	t.Cleanup(func() { db.Close() })
	studio, err := NewHub(ctx, t.TempDir(), "studio", work.New(db).ServePairedNode)
	must(t, err)
	var offline atomic.Bool
	target := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if offline.Load() {
			http.Error(w, "offline", http.StatusServiceUnavailable)
			return
		}
		studio.Direct(w, r)
	}))
	defer target.Close()
	must(t, n.act(Action{Op: "pair", Address: target.URL, Code: studio.view().Code}))
	hubRequest, nodeRequest := studio.view().Requests[0], n.view().Requests[0]
	must(t, studio.act(Action{Op: "approve", ID: hubRequest.Key, Code: nodeRequest.Verify}))
	must(t, n.act(Action{Op: "confirm", ID: nodeRequest.Key, Code: hubRequest.Verify}))
	if !attached || n.view().Active != "local" {
		t.Fatal("saving a computer changed the source")
	}
	choose := Action{Op: "switch", ID: studio.id.ID}
	offline.Store(true)
	if n.act(choose) == nil || !attached || n.view().Active != "local" {
		t.Fatal("unreachable target displaced the current source")
	}
	offline.Store(false)
	must(t, n.act(choose))
	until(t, func() bool { return studio.view().Peers[0].Online })
	if attached || home.WorkspaceName() != "laptop" || n.view().Active != studio.id.ID {
		t.Fatal("switching task source must leave the original workspace in place")
	}
	must(t, n.act(Action{Op: "switch", ID: "local"}))
	until(t, func() bool { return !studio.view().Peers[0].Online })
	if !attached || n.view().Active != "local" || len(n.view().Peers) != 2 {
		t.Fatal("failed to return to the local source and keep the saved target")
	}
}

func TestSwitch(t *testing.T) {
	ctx := t.Context()
	cfg := node.Config{Name: "pair-test", DataDir: t.TempDir(), Outside: node.OutsideConfig{Disabled: true}}
	n, err := NewNode(ctx, cfg, "/bin/true", "", "")
	must(t, err)
	defer func() { n.Close() }()
	var first *Hub
	for _, relay := range []bool{false, true} {
		tri, _ := triage.New(triage.Config{})
		db, err := store.Open(filepath.Join(t.TempDir(), "hub.db"), tri)
		must(t, err)
		t.Cleanup(func() { db.Close() })
		m := work.New(db)
		h, err := NewHub(ctx, t.TempDir(), "hub", m.ServePairedNode)
		must(t, err)
		var ts *httptest.Server
		if relay {
			ts = httptest.NewServer(Relay("test"))
			defer ts.Close()
			must(t, h.act(Action{Op: "relay", Address: ts.URL, Secret: "test"}))
			until(t, func() bool { return h.view().Status == "中继在线" })
		} else {
			first = h
			ts = httptest.NewServer(http.HandlerFunc(h.Direct))
			defer ts.Close()
		}
		must(t, n.act(Action{Op: "pair", Address: ts.URL, Relay: relay, Code: h.view().Code}))
		q := h.view().Requests[0]
		if q.ID[:10] != n.view().ShortID || n.view().Requests[0].ID[:10] != h.view().ShortID {
			t.Fatal("local identifiers do not match the other device's view")
		}
		confirm := Action{Op: "confirm", ID: n.view().Requests[0].Key, Code: q.Verify}
		if err := n.act(confirm); err == nil {
			t.Fatal("accepted without approval")
		}
		must(t, h.act(Action{Op: "approve", ID: q.Key, Code: n.view().Requests[0].Verify}))
		must(t, n.act(confirm))
		must(t, n.act(Action{Op: "switch", ID: h.id.ID}))
		until(t, func() bool { return n.view().Status == "已连接" && h.view().Peers[0].Online })
		if relay {
			until(t, func() bool { return !first.view().Peers[0].Online })
			n.Close()
			n, err = NewNode(ctx, cfg, "/bin/true", "", "")
			must(t, err)
			until(t, func() bool { return n.view().Status == "已连接" })
			must(t, h.act(Action{Op: "rotate"}))
			until(t, func() bool { return h.view().Status == "中继在线" })
			must(t, h.act(Action{Op: "revoke", ID: q.ID}))
			until(t, func() bool { return n.view().Status != "已连接" })
			if err := n.probe(n.selected(h.id.ID)); err == nil || err.Error() != "节点尚未获准或已撤销" {
				t.Fatalf("expected explicit revocation, got %v", err)
			}
			must(t, n.act(Action{Op: "switch", ID: first.id.ID}))
			until(t, func() bool { return first.view().Peers[0].Online })
		}
	}
}

func TestRelayMissingTarget(t *testing.T) {
	ts := httptest.NewServer(Relay("test"))
	defer ts.Close()
	n, err := NewNode(t.Context(), node.Config{Name: "trial", DataDir: t.TempDir()}, "/bin/true", "", "")
	must(t, err)
	defer n.Close()
	err = n.act(Action{Op: "pair", Address: ts.URL, Relay: true, Code: "123456789"})
	if err == nil || err.Error() != "未连上目标 Hub，请核对九位匹配码和中继地址，并确认对方显示「中继在线」" {
		t.Fatalf("missing code: %v", err)
	}
	if len(n.view().Requests) != 0 || len(n.view().Peers) != 0 {
		t.Fatal("missing route created a pending or saved device")
	}
	err = n.probe(Peer{ID: n.id.ID, Address: ts.URL, Relay: true})
	if err == nil || err.Error() != "未连上目标 Hub，请确认对方显示「中继在线」后重试" {
		t.Fatalf("offline target: %v", err)
	}
}

func TestPairingDenials(t *testing.T) {
	h, err := NewHub(t.Context(), t.TempDir(), "test", nil)
	must(t, err)
	ts := httptest.NewServer(http.HandlerFunc(h.Direct))
	defer ts.Close()
	cfg := node.Config{Name: "test", DataDir: t.TempDir()}
	n, err := NewNode(t.Context(), cfg, "/bin/true", "", "")
	must(t, err)
	defer n.Close()
	a := Action{Op: "pair", Address: ts.URL, Code: h.view().Code}
	must(t, n.act(a))
	q := h.view().Requests[0]
	if h.act(Action{Op: "approve", ID: q.Key, Code: "invalid"}) == nil || len(h.view().Requests) > 0 {
		t.Fatal("bad code accepted or reusable")
	}
	if n.act(Action{Op: "confirm", ID: n.view().Requests[0].Key, Code: "invalid"}) == nil {
		t.Fatal("bad hub code accepted")
	}
	expired := h.request(Peer{ID: "test"}, "123456654321")
	expired.Until = time.Now().Add(-time.Minute)
	h.pending[expired.Key] = expired
	if h.act(Action{Op: "approve", ID: expired.Key, Code: "654321"}) == nil {
		t.Fatal("expired request accepted")
	}
	must(t, h.act(Action{Op: "rotate"}))
	h.last = time.Time{}
	if n.act(a) == nil {
		t.Fatal("old code still valid")
	}
	if len(n.view().Peers)+len(h.view().Peers) != 0 {
		t.Fatal("unexpected grants")
	}
}
func TestRestrictedRelay(t *testing.T) {
	ts := httptest.NewServer(Relay("secret"))
	defer ts.Close()
	if _, err := dial(t.Context(), ts.URL, "/link/wait", "123456789", "bad"); err == nil {
		t.Fatal("anonymous registration")
	}
	for _, path := range []string{"/", "/api/node", "/api/pairing", "/pairing", "/api/settings"} {
		resp, err := http.Get(ts.URL + path)
		must(t, err)
		resp.Body.Close()
		if resp.StatusCode != 404 {
			t.Fatal(path)
		}
	}
}

func TestLegacyConfig(t *testing.T) {
	tri, _ := triage.New(triage.Config{})
	db, err := store.Open(filepath.Join(t.TempDir(), "hub.db"), tri)
	must(t, err)
	defer db.Close()
	m := work.New(db)
	ts := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/api/node" || r.Header.Get("Authorization") != "Bearer legacy-test" {
			w.WriteHeader(401)
			return
		}
		m.ServeNode(w, r)
	}))
	defer ts.Close()
	cfg := node.Config{Name: "legacy-node", DataDir: t.TempDir(), Outside: node.OutsideConfig{Disabled: true}}
	n, err := NewNode(t.Context(), cfg, "/bin/true", ts.URL, "legacy-test")
	must(t, err)
	defer n.Close()
	until(t, func() bool { return n.view().Status == "已连接" })
	must(t, n.act(Action{Op: "switch", ID: "off"}))
	must(t, n.act(Action{Op: "switch", ID: "legacy"}))
	until(t, func() bool { return n.view().Status == "已连接" })
}

func TestRelayRegistrationRecovery(t *testing.T) {
	h, err := NewHub(t.Context(), t.TempDir(), "test", nil)
	must(t, err)
	ts := httptest.NewServer(Relay("correct"))
	defer ts.Close()
	set := func(key string) {
		t.Helper()
		must(t, h.act(Action{Op: "relay", Address: ts.URL, Secret: key}))
	}
	set("wrong")
	until(t, func() bool {
		return h.view().Status == "中继拒绝注册，请核对注册密钥和代理访问权限"
	})
	set("correct")
	until(t, func() bool { return h.view().Status == "中继在线" })
	must(t, h.act(Action{Op: "relay"}))
	if got := h.view().Status; got != "未启用中继" {
		t.Fatal(got)
	}
}

func TestRelayRegistrationDiagnostics(t *testing.T) {
	for _, tc := range []struct {
		name              string
		code              int
		expected, joining string
	}{
		{"gateway_auth", 401, "中继拒绝注册，请核对注册密钥和代理访问权限", "中继拒绝连接，请检查中继地址和代理访问权限"},
		{"wrong_path", 404, "中继握手失败，请检查地址和反向代理的 WebSocket 配置", ""},
		{"busy", 503, "中继暂时不可用，正在重试", "中继暂时不可用，请稍后重试"},
		{"untrusted_certificate", 0, "无法验证中继证书，请检查域名和 HTTPS 证书", ""},
	} {
		t.Run(tc.name, func(t *testing.T) {
			handler := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if tc.code == 0 {
					t.Error("untrusted server received an HTTP request")
					return
				}
				http.Error(w, "sensitive proxy response", tc.code)
			})
			start := httptest.NewServer
			if tc.code == 0 {
				start = httptest.NewTLSServer
			}
			ts := start(handler)
			defer ts.Close()
			for _, role := range []string{"wait", "join"} {
				secret, want := "test-secret", tc.expected
				if role == "join" {
					secret = ""
					if tc.joining != "" {
						want = tc.joining
					}
				}
				_, err := dial(t.Context(), ts.URL, "/link/"+role, "123456789", secret)
				if err == nil || err.Error() != want {
					t.Fatalf("unexpected %s diagnostic: %v", role, err)
				}
			}
		})
	}
}
