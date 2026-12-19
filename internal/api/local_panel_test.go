package api

import (
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestLocalPanelBoundary(t *testing.T) {
	handler := LocalPanel(func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(204) })
	for _, tc := range []struct {
		source, host, forwarded, origin string
		want                            int
	}{
		{"127.0.0.1:1234", "localhost:7789", "", "http://localhost:7789", 204},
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
	}
}
