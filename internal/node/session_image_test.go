package node

import (
	"path/filepath"
	"testing"
)

func TestOutsideImage(t *testing.T) {
	dir := t.TempDir()
	const id = "codex:" + tidLive
	png := "\x89PNG\r\n\x1a\n"
	writeFile(t, filepath.Join(dir, "picture.png"), png)
	log := filepath.Join(t.TempDir(), "sample.jsonl")
	writeFile(t, log, `{"type":"response_item","payload":{"type":"message","role":"user","content":[{"type":"input_text","text":"![示例](picture.png)"}]}}
{"type":"response_item","payload":{"type":"message","role":"assistant","content":[{"type":"output_text","text":"![示例](picture.png)"}]}}
`)
	n, err := New(Config{DataDir: t.TempDir(), Workspaces: []Workspace{{Name: "project", Path: dir}}}, nil, "")
	if err != nil {
		t.Fatal(err)
	}
	file := outsideFile{cwd: dir, path: log, runtime: "codex"}
	n.outside.files = map[string]outsideFile{id: file}
	events, err := n.OutsideEvents(id, 0)
	if err != nil || len(events) != 2 {
		t.Fatalf("events: %v %v", events, err)
	}
	req := SessionImageRequest{Outside: id, Seq: events[1].Seq, Ref: "picture.png", Workdir: t.TempDir()}
	if data, err := n.SessionImage(t.Context(), req); err != nil || string(data) != png {
		t.Fatalf("read %q: %v", data, err)
	}
	reject := func(r SessionImageRequest) {
		t.Helper()
		if _, err := n.SessionImage(t.Context(), r); err == nil {
			t.Fatalf("unexpected read: %+v", r)
		}
	}
	reject(SessionImageRequest{Outside: id, Seq: events[0].Seq, Ref: req.Ref})
	reject(SessionImageRequest{Outside: id, Seq: req.Seq + 1, Ref: req.Ref})
	reject(SessionImageRequest{Outside: id, Seq: req.Seq, Ref: "other.png"})
	n.cfg.Workspaces[0].Worktree = true
	reject(req)
	n.cfg.Workspaces[0].Worktree = false
	file.cwd = t.TempDir()
	n.outside.files[id] = file
	reject(req)
	delete(n.outside.files, id)
	reject(req)
}
