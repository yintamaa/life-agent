package api

import (
	"testing"
)

func TestPriorityAPI(t *testing.T) {
	server, _, conn := setup(t)
	handler := server.Handler()
	admin := map[string]string{"X-Lifeagent-Admin": "1"}
	const target = "/api/priorities"
	response := do(handler, "GET", target, "", nil)
	if response.Code != 200 || response.Header().Get("Cache-Control") != "no-store" {
		t.Fatal(response)
	}
	body := `{"id":"unknown","revision":1,"state":"done"}`
	if response := do(handler, "POST", target, body, nil); response.Code != 403 {
		t.Fatal(response)
	}
	if response := do(handler, "POST", target, body, admin); response.Code != 409 {
		t.Fatal(response)
	}
	if response := do(handler, "POST", target, `{"id":"unknown","revision":1,"state":"send"}`, admin); response.Code != 400 {
		t.Fatal(response)
	}
	if conn.sends.Load() != 0 {
		t.Fatal("unexpected send")
	}
}
