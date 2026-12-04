package api

import (
	"net/http"
	"strings"
	"testing"

	"github.com/yintamaa/life-agent/internal/work"
)

func TestAssistantEndpoints(t *testing.T) {
	srv, st, _ := setup(t)
	h := srv.Handler()
	if w := do(h, "GET", "/api/assistant", "", nil); w.Code != http.StatusServiceUnavailable {
		t.Fatalf("without work: %d", w.Code)
	}
	srv.Work = work.New(st)
	w := do(h, "GET", "/api/assistant", "", nil)
	if w.Code != 200 || !strings.Contains(w.Body.String(), `"main":null`) || !strings.Contains(w.Body.String(), `"notes":[]`) ||
		!strings.Contains(w.Body.String(), `"agent_ready":false`) {
		t.Fatalf("state: %d %s", w.Code, w.Body.String())
	}
	if w := do(h, "POST", "/api/assistant/messages", `{"text":"  "}`, nil); w.Code != 400 {
		t.Fatalf("empty message: %d", w.Code)
	}
	if w := do(h, "POST", "/api/assistant/messages", `{"text":"做点事"}`, nil); w.Code != 400 || !strings.Contains(w.Body.String(), "没有可用的 Agent") {
		t.Fatalf("no agents: %d %s", w.Code, w.Body.String())
	}
	if w := do(h, "POST", "/api/assistant/notes/nope", `{"action":"accept"}`, nil); w.Code != 404 {
		t.Fatalf("unknown note: %d", w.Code)
	}
	if w := do(h, "POST", "/api/assistant/handoff", "", nil); w.Code != http.StatusConflict {
		t.Fatalf("handoff without main: %d", w.Code)
	}
	if w := do(h, "GET", "/api/counts", "", nil); !strings.Contains(w.Body.String(), `"notes_needs":0`) {
		t.Fatalf("counts: %s", w.Body.String())
	}
}
