package api

import (
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
)

func TestPhoneConnect(t *testing.T) {
	for _, origin := range []string{"https://hub.example.org:8443", "https://hub.example.org:8443?token=DoNotEcho"} {
		r := httptest.NewRequest(http.MethodPost, "/api/device/connect", strings.NewReader(url.Values{"origin": {origin}}.Encode()))
		r.Header.Set("Content-Type", "application/x-www-form-urlencoded")
		r.Header.Set("Origin", "https://"+r.Host)
		r.Header.Set("Sec-Fetch-Site", "same-origin")
		w := httptest.NewRecorder()
		phoneConnect(w, r)
		if w.Header().Get("Referrer-Policy") != "same-origin" {
			t.Fatal("same-origin forms must preserve Origin")
		}
		b := w.Body.String()
		if strings.Contains(b, "DoNotEcho") || strings.Contains(b, "data:image/png;base64,") == strings.Contains(origin, "?") || w.Header().Get("Cache-Control") != "no-store" {
			t.Fatal("wrong QR or unsafe output")
		}
	}
}

func TestPhoneConnectRejectForeignForm(t *testing.T) {
	r := httptest.NewRequest(http.MethodPost, "/api/device/connect", nil)
	r.Header.Set("Origin", "https://foreign.example")
	w := httptest.NewRecorder()
	phoneConnect(w, r)
	if w.Code != http.StatusForbidden {
		t.Fatal(w.Code)
	}
}
