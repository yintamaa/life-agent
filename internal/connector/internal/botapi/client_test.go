package botapi

import (
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func TestCredentialBearingRequests(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/botEXAMPLE/redirect":
			http.Redirect(w, r, "/unexpected", http.StatusTemporaryRedirect)
		case "/botEXAMPLE/reject":
			fmt.Fprint(w, `{"ok":false,"error":"EXAMPLE"}`)
		default:
			t.Error("followed a provider redirect")
		}
	}))
	for _, method := range []string{"redirect", "reject"} {
		err := Call(t.Context(), srv.URL+"/botEXAMPLE/"+method, "EXAMPLE", map[string]string{}, &struct{}{})
		if err == nil || strings.Contains(err.Error(), "EXAMPLE") {
			t.Fatal("raw credentials in error")
		}
	}
	srv.Close()
	if err := Call(t.Context(), srv.URL+"/botEXAMPLE/getUpdates", "", nil, &struct{}{}); err == nil || strings.Contains(err.Error(), "EXAMPLE") {
		t.Fatal("raw transport error")
	}
}

func TestRateLimitDelay(t *testing.T) {
	for _, tc := range []struct {
		header, body string
		seconds      int
	}{
		{"40", "", 40}, {"", `{"parameters":{"retry_after":25}}`, 25}, {"-2", "secret", 60}, {"100000000000", "", 86400},
	} {
		res := &http.Response{Header: http.Header{"Retry-After": {tc.header}}, Body: io.NopCloser(strings.NewReader(tc.body))}
		var limited *RateLimit
		err := throttled(res)
		if !errors.As(err, &limited) || limited.RetryAfter() != time.Duration(tc.seconds)*time.Second || strings.Contains(err.Error(), "secret") {
			t.Fatal(tc, err)
		}
	}
}
