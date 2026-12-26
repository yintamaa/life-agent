package api

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestLocalPanelBoundary(t *testing.T) {
	srv, _, _ := setup(t)
	srv.WorkspaceName = func() string { return "Studio" }
	srv.WorkspaceScope = func() string { return "test-only" }
	info := srv.Handler()
	handler := LocalPanel(func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(204) })
	for _, tc := range []struct {
		source, host, forwarded, origin string
		want                            int
	}{
		{"127.0.0.1:1234", "localhost:7789", "", "http://localhost:7789", 204},
		{"[::1]:1234", "[::1]:7788", "", "", 204},
		{"127.0.0.1:1234", "127.0.0.1:7788", "", "", 204},
		{"127.0.0.1:1234", "example.org", "", "", 403},
		{"127.0.0.1:1234", "localhost:7789", "192.0.2.1", "", 403},
		{"127.0.0.1:1234", "localhost:7789", "", "https://example.org", 403},
		{"192.0.2.1:1234", "localhost:7789", "", "", 403},
	} {
		req := httptest.NewRequest("POST", "http://"+tc.host+"/api/pairing", nil)
		req.RemoteAddr = tc.source
		req.Header.Set("Origin", tc.origin)
		req.Header.Set("X-Forwarded-For", tc.forwarded)
		w := httptest.NewRecorder()
		handler(w, req)
		if w.Code != tc.want {
			t.Errorf("%+v got %d", tc, w.Code)
		}

		// The workbench can discover the link without fetching invitations or peers.
		req.Method, req.URL.Path = "GET", "/api/device/info"
		w = httptest.NewRecorder()
		info.ServeHTTP(w, req)
		var caps struct {
			Pairing        *bool
			Workspace      string
			WorkspaceScope string
		}
		if w.Code != http.StatusOK || w.Header().Get("Cache-Control") != "no-store" ||
			json.Unmarshal(w.Body.Bytes(), &caps) != nil || caps.Pairing == nil || *caps.Pairing != (tc.want == 204) ||
			(caps.Workspace == "Studio") != (tc.want == 204) || (caps.WorkspaceScope == "test-only") != (tc.want == 204) {
			t.Errorf("device info disagrees with local panel: %+v got %d %s", tc, w.Code, w.Body.String())
		}
	}
}
