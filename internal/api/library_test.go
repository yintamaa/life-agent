package api

import (
	"context"
	"net/http/httptest"
	"strings"
	"testing"

	kb "github.com/yintamaa/life-agent/internal/knowledge"
)

func TestLibraryAPI(t *testing.T) {
	s, db, _ := setup(t)
	h := s.Handler()
	add := func(ip string, admin bool) int {
		r := httptest.NewRequest("POST", "http://127.0.0.1/api/library/add", strings.NewReader(`{"link":"https://example.org/design.md","project":"Test"}`))
		r.RemoteAddr = ip + ":1234"
		if admin {
			r.Header.Set("X-Lifeagent-Admin", "1")
		}
		w := httptest.NewRecorder()
		h.ServeHTTP(w, r)
		return w.Code
	}
	if add("192.0.2.1", true) != 403 || add("127.0.0.1", false) != 403 || add("127.0.0.1", true) != 200 {
		t.Fatal("local management gate")
	}
	ctx := context.Background()
	links, err := db.Links(ctx)
	if err != nil || len(links) != 1 {
		t.Fatal(err)
	}
	if err = db.PublishLink(ctx, links[0], kb.Snapshot{Documents: []kb.Document{{Text: "# Details\nalpha\n# Rules\nbeta"}}}, nil); err != nil {
		t.Fatal(err)
	}
	w := do(h, "GET", "/api/library?q=beta", "", nil)
	if w.Code != 200 || strings.Contains(w.Body.String(), "alpha") || !strings.Contains(w.Body.String(), `"total":1`) {
		t.Fatal(w.Code, w.Body)
	}
}
