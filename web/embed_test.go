package web

import (
	"io/fs"
	"testing"
	"testing/fstest"
)

func TestPreviewOverlay(t *testing.T) {
	p := preview{base: fstest.MapFS{"assets/index-old.js": {Data: []byte("old")}}, dir: fstest.MapFS{
		"index.html": {Data: []byte("index")}, "assets/index-new.css": {Data: []byte("new")}, "notes.txt": {Data: []byte("private")},
	}}
	for name, want := range map[string]string{"index.html": "index", "assets/index-new.css": "new", "assets/index-old.js": "old"} {
		if got, err := fs.ReadFile(p, name); err != nil || string(got) != want {
			t.Errorf("%s: %v", name, err)
		}
	}
	if _, err := p.Open("notes.txt"); err == nil {
		t.Fatal("unrelated path exposed")
	}
}

func TestEntryRejectsIncompleteBundle(t *testing.T) {
	files := fstest.MapFS{"index.html": {Data: []byte(`<script src="/assets/index-run.js"></script><link href="./assets/index-theme.css">`)}}
	if Entry(files) != "" {
		t.Fatal("missing files")
	}
	files["assets/index-run.js"] = &fstest.MapFile{Data: []byte("ok")}
	files["assets/index-theme.css"] = &fstest.MapFile{}
	if Entry(files) != "" {
		t.Fatal("empty stylesheet")
	}
	files["assets/index-theme.css"].Data = []byte("ok")
	if got := Entry(files); got != "assets/index-run.js" {
		t.Fatal(got)
	}
}
