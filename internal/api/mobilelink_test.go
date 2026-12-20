package api

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestPhoneConnect(t *testing.T) {
	for _, method := range []string{"GET", "POST"} {
		r := httptest.NewRequest(method, "/api/device/connect?token=DoNotEcho", strings.NewReader("origin=DoNotEcho"))
		w := httptest.NewRecorder()
		phoneConnect(w, r)
		if w.Code != http.StatusSeeOther || w.Header().Get("Location") != "/pairing" || w.Header().Get("Cache-Control") != "no-store" || strings.Contains(w.Body.String(), "DoNotEcho") {
			t.Fatalf("unexpected legacy page %d %s", w.Code, w.Body.String())
		}
	}
}
