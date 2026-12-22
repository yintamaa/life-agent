package api

import (
	"bytes"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/yintamaa/life-agent/internal/node"
	"github.com/yintamaa/life-agent/internal/store"
	"github.com/yintamaa/life-agent/internal/work"
)

func TestSessionImage(t *testing.T) {
	s, db, _ := setup(t)
	s.Work = work.New(db)
	dir := t.TempDir()
	n, err := node.New(node.Config{Name: "local", DataDir: t.TempDir(), Workspaces: []node.Workspace{{Name: "sample", Path: dir}}}, s.Work, "")
	if err != nil {
		t.Fatal(err)
	}
	link := work.LocalLink{N: n}
	s.Work.Attach(link)
	t.Cleanup(s.Work.Wait)
	png := []byte("\x89PNG\r\n\x1a\n")
	write := func(name string) {
		if err := os.WriteFile(filepath.Join(dir, name), png, 0600); err != nil {
			t.Fatal(err)
		}
	}
	write("other.png")
	h := s.Handler()
	text := "![预览](design.png)"
	for _, runtime := range []string{"codex", "claude-code", "agy", "t3", "traecli"} {
		id := "sample-" + runtime
		if err := db.CreateTask(t.Context(), store.Task{ID: id, Node: "local", Workspace: "sample", Runtime: runtime, Status: store.TaskIdle}); err != nil {
			t.Fatal(err)
		}
		if err := db.UpdateTask(t.Context(), id, store.TaskPatch{Workdir: &dir, Result: &text}); err != nil {
			t.Fatal(err)
		}
		for _, typ := range []string{"result", "text", "user", "tool_result", "thinking", "error", "approval"} {
			if _, err := db.AppendTaskEvent(t.Context(), id, typ, map[string]string{"text": text}, time.Now()); err != nil {
				t.Fatal(err)
			}
		}
		base := "/api/tasks/" + id + "/events/"
		read := func(path string, status int) {
			t.Helper()
			w := do(h, "GET", base+path, "", nil)
			if w.Code != status || w.Header().Get("Cache-Control") != "private, no-store" || w.Header().Get("Cross-Origin-Resource-Policy") != "same-origin" {
				t.Fatalf("%s: %d", path, w.Code)
			}
			if status == 200 && (!bytes.Equal(w.Body.Bytes(), png) || w.Header().Get("Content-Type") != "image/png" || w.Header().Get("X-Content-Type-Options") != "nosniff") {
				t.Fatal("unexpected image")
			}
		}
		path := "1/image?ref=design.png"
		if runtime == "codex" {
			read(path, 404)
			write("design.png")
		}
		for _, seq := range []string{"0", "1", "2"} {
			read(seq+"/image?ref=design.png", 200)
		}
		for _, seq := range []string{"3", "4", "5", "6", "7", "8"} {
			read(seq+"/image?ref=design.png", 404)
		}
		read("1/image?ref=other.png", 404)
		read("-1/image?ref=design.png", 400)
		if w := do(h, "GET", base+path, "", map[string]string{"Sec-Fetch-Site": "cross-site"}); w.Code != 403 {
			t.Fatal(w.Code)
		}
		for _, ua := range []string{"LifeAgentIOS/1", "LifeAgentAndroid/1"} {
			req := httptest.NewRequest(http.MethodGet, base+path, nil)
			req.Header.Set("User-Agent", ua)
			w := httptest.NewRecorder()
			s.PhoneHandler()(false, w, req)
			if w.Code != 200 || !bytes.Equal(w.Body.Bytes(), png) {
				t.Fatal(ua, w.Code)
			}
		}
		changed := t.TempDir()
		writePath := filepath.Join(changed, "design.png")
		if err := os.WriteFile(writePath, png, 0600); err != nil {
			t.Fatal(err)
		}
		if err := db.UpdateTask(t.Context(), id, store.TaskPatch{Workdir: &changed}); err != nil {
			t.Fatal(err)
		}
		read(path, 404)
	}
}
