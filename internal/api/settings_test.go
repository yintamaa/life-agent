package api

import (
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/yintamaa/life-agent/pkg/configedit"
)

func TestSettingsLocalOnly(t *testing.T) {
	s, _, _ := setup(t)
	s.Auth = NewAuthenticator(AuthConfig{})
	s.EditSettings = func(change *configedit.Change) (configedit.Snapshot, error) {
		if change != nil {
			return configedit.Snapshot{}, configedit.ErrConflict
		}
		return configedit.Snapshot{Version: "ok"}, nil
	}
	handler := s.Handler()
	for _, tc := range []struct {
		method, admin, site, origin, forward string
		code                                 int
	}{
		{"GET", "1", "same-origin", "", "", 200},
		{"GET", "", "same-origin", "", "", 403},
		{"GET", "1", "cross-site", "", "", 403},
		{"GET", "1", "same-origin", "", "192.0.2.1", 403},
		{"POST", "1", "same-origin", "", "", 403},
		{"POST", "1", "same-origin", "http://localhost:1234", "", 409},
	} {
		r := httptest.NewRequest(tc.method, "http://localhost:1234/api/settings", strings.NewReader(`{"version":"old","values":{"triage.vip":"test"}}`))
		r.RemoteAddr = "127.0.0.1:12345"
		r.Header.Set("X-Lifeagent-Admin", tc.admin)
		r.Header.Set("Sec-Fetch-Site", tc.site)
		r.Header.Set("Origin", tc.origin)
		r.Header.Set("X-Forwarded-For", tc.forward)
		w := httptest.NewRecorder()
		handler.ServeHTTP(w, r)
		if w.Code != tc.code {
			t.Errorf("%+v got %d", tc, w.Code)
		}
	}
}
