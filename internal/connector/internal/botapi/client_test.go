package botapi

import (
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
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
