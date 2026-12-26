package api

import (
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/yintamaa/life-agent/pkg/configedit"
	"github.com/yintamaa/life-agent/pkg/pairing"
)

func TestPhoneHandlerPrivileges(t *testing.T) {
	s, _, _ := setup(t)
	s.Auth = NewAuthenticator(AuthConfig{})
	s.EditSettings = func(change *configedit.Change) (configedit.Snapshot, error) {
		return configedit.Snapshot{Version: "ok"}, nil
	}
	s.WorkspaceName = func() string { return "Studio" }
	s.WorkspaceScope = func() string { return "local-only" }
	h := s.PhoneHandler()
	for _, platform := range []string{"android", "ios"} {
		for _, tc := range []struct {
			path   string
			manage bool
			marker string
			want   int
		}{
			{"/api/settings", false, "1", 403},
			{"/api/settings", true, "", 403},
			{"/api/settings", true, "1", 200},
			{"/api/connections", false, "1", 403},
			{"/api/connections", true, "1", 200},
			{"/api/node", true, "1", 404},
			{"/api/device/connect", true, "1", 404},
			{"/api/device/info", false, "", 200},
			{"/api/device/info", true, "", 200},
		} {
			r := httptest.NewRequest("GET", "http://localhost:7788"+tc.path, nil)
			r.RemoteAddr = "127.0.0.1:12345"
			if platform == "ios" {
				r.Header.Set("User-Agent", "LifeAgentIOS/0.1")
			}
			r.Header.Set("X-Lifeagent-Admin", tc.marker)
			r.Header.Set("Sec-Fetch-Site", "same-origin")
			r.Header.Set("X-Forwarded-For", "127.0.0.1")
			w := httptest.NewRecorder()
			h(tc.manage, w, r)
			if w.Code != tc.want {
				t.Errorf("%+v got %d %s", tc, w.Code, w.Body.String())
			}
			if tc.path == "/api/device/info" && (strings.Contains(w.Body.String(), "workspaceScope") || !strings.Contains(w.Body.String(), `"user":"`+platform+`"`) ||
				!strings.Contains(w.Body.String(), `"workspace":"Studio"`) || !strings.Contains(w.Body.String(), `"pairing":false`) || strings.Contains(w.Body.String(), `"manage":true`) != tc.manage) {
				t.Error(w.Body.String())
			}
		}
	}
	r := httptest.NewRequest("GET", "http://localhost:7788/api/settings", nil)
	r.Header.Set("X-Lifeagent-Admin", "1")
	r.Header.Set("X-Lifeagent-User", "android")
	r.Header.Set("X-Lifeagent-Manage", "1")
	r.Header.Set("Sec-Fetch-Site", "same-origin")
	w := httptest.NewRecorder()
	s.Handler().ServeHTTP(w, r)
	if w.Code != 403 && w.Code != 401 {
		t.Fatalf("browser-supplied identity granted permissions: %d", w.Code)
	}
}

func TestDeviceInfoIncludesReadOnlyConnectionSummary(t *testing.T) {
	s, _, _ := setup(t)
	s.ConnectionChecks = func() []pairing.Check {
		return []pairing.Check{
			{Kind: pairing.LAN, State: "online", LatencyMS: 4},
			{Kind: pairing.Tailscale, State: "idle"},
			{Kind: pairing.Relay, State: "unconfigured"},
		}
	}
	req := httptest.NewRequest("GET", "https://remote.example.org/api/device/info", nil)
	w := httptest.NewRecorder()
	s.PhoneHandler()(false, w, req)
	body := w.Body.String()
	for _, expected := range []string{`"checks":[`, `"Kind":"lan"`, `"LatencyMS":4`, `"Kind":"tailscale"`, `"Kind":"relay"`, `"pairing":false`} {
		if !strings.Contains(body, expected) {
			t.Fatalf("expected %s in %s", expected, body)
		}
	}
}

func TestPhoneReasoningRequiresManagement(t *testing.T) {
	s, _, _ := setup(t)
	s.Auth = NewAuthenticator(AuthConfig{})
	calls := 0
	s.EditSettings = func(change *configedit.Change) (configedit.Snapshot, error) {
		calls++
		if change == nil || change.Values["reasoning.codex"] != "high" {
			t.Fatal("setting missing")
		}
		return configedit.Snapshot{Version: "new"}, nil
	}
	handle := s.PhoneHandler()
	for _, tc := range []struct {
		grant  bool
		marker string
		want   int
	}{
		{false, "1", 403}, {true, "", 403}, {true, "1", 200}, {false, "1", 403},
	} {
		r := httptest.NewRequest("POST", "https://localhost/api/settings", strings.NewReader(`{"version":"current","values":{"reasoning.codex":"high"}}`))
		r.Header.Set("X-Lifeagent-Admin", tc.marker)
		r.Header.Set("Content-Type", "application/json")
		w := httptest.NewRecorder()
		handle(tc.grant, w, r)
		if w.Code != tc.want {
			t.Fatalf("unexpected %d: %s", w.Code, w.Body)
		}
	}
	if calls != 1 {
		t.Fatalf("%d edits after permission changes", calls)
	}
}
