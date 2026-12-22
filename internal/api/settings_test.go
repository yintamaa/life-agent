package api

import (
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/yintamaa/life-agent/pkg/configedit"
)

func TestUpgradeProtectsSubmissions(t *testing.T) {
	for _, client := range []string{"web", "LifeAgentAndroid/0.6.0", "LifeAgentIOS/0.4.0"} {
		t.Run(client, func(t *testing.T) {
			s, _, _ := setup(t)
			s.Auth = NewAuthenticator(AuthConfig{})
			saves := 0
			s.EditSettings = func(change *configedit.Change) (configedit.Snapshot, error) {
				if change != nil {
					saves++
					if s.PrepareUpgrade(func() error {
						t.Fatal("ran the handover check while saving")
						return nil
					}) == nil {
						t.Fatal("accepted upgrade during a save")
					}
				}
				return configedit.Snapshot{Version: "ok"}, nil
			}
			web, phone := s.Handler(), s.PhoneHandler()
			request := func(method string, code int) {
				t.Helper()
				r := httptest.NewRequest(method, "http://localhost:1234/api/settings", strings.NewReader(`{"version":"old","values":{"triage.vip":"test"}}`))
				w := httptest.NewRecorder()
				r.Header.Set("X-Lifeagent-Admin", "1")
				if client == "web" {
					r.RemoteAddr = "127.0.0.1:12345"
					r.Header.Set("Sec-Fetch-Site", "same-origin")
					r.Header.Set("Origin", "http://localhost:1234")
					web.ServeHTTP(w, r)
				} else {
					r.Header.Set("User-Agent", client)
					phone(true, w, r)
				}
				if w.Code != code || (code == 503 && !strings.Contains(w.Body.String(), "此次操作未提交")) {
					t.Fatalf("%s got %d %s", method, w.Code, w.Body)
				}
			}
			busy := errors.New("busy pairing")
			if err := s.PrepareUpgrade(func() error { return busy }); err != busy {
				t.Fatalf("expected the existing guard to reject the swap, got %v", err)
			}
			request(http.MethodPost, 200)
			if err := s.PrepareUpgrade(func() error { return nil }); err != nil {
				t.Fatal(err)
			}
			request(http.MethodPost, 503)
			request(http.MethodGet, 200)
			if saves != 1 {
				t.Fatalf("saved %d times", saves)
			}
		})
	}
}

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
