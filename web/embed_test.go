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
