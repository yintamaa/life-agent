package dialog

import (
	"bytes"
	"os"
	"path/filepath"
	"testing"
)

func TestImageReferences(t *testing.T) {
	for text, ref := range map[string]string{
		"### A\n![方案](docs/ux/moki/notebook.png)": "docs/ux/moki/notebook.png",
		"| [预览](<简 介.jpg> \"title\") |":           "简 介.jpg",
		"![a](a%20b(2).PNG)":                      "a%20b(2).PNG",
		"[a](./photo.webp)":                       "./photo.webp",
	} {
		if !ReferencesImage(text, ref) {
			t.Errorf("missing %q", ref)
		}
	}
	for _, text := range []string{"pic.png", "![a](sub/pic.png)", "![a](https://example.org/pic.png)", "![a](pic.png", "[pic.png](other.png)",
		"```sh\n![a](pic.png)\n```", "`![a](pic.png)`", "~~~\n[a](pic.png)", "    ![a](pic.png)"} {
		if ReferencesImage(text, "pic.png") {
			t.Errorf("unexpected reference in %q", text)
		}
	}
	if !ReferencesImage("```ts\ncode\n```\n`sample` ![ok](pic.png)", "pic.png") {
		t.Fatal("a link after a closed fence should still work")
	}
}

func TestReadImage(t *testing.T) {
	base := t.TempDir()
	root := filepath.Join(base, "workspace")
	if err := os.MkdirAll(filepath.Join(root, "pics"), 0700); err != nil {
		t.Fatal(err)
	}
	png := []byte("\x89PNG\r\n\x1a\n")
	save := func(path string, b []byte) {
		t.Helper()
		if err := os.WriteFile(filepath.Join(root, path), b, 0600); err != nil {
			t.Fatal(err)
		}
	}
	save("../other.png", png)
	save("pics/a b.png", png)
	save(".hidden.png", png)
	save("wrong.png", []byte("<svg/>"))
	save("big.png", png)
	if err := os.Truncate(filepath.Join(root, "big.png"), MaxImageBytes+1); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(filepath.Join(base, "other.png"), filepath.Join(root, "link.png")); err != nil {
		t.Fatal(err)
	}
	for _, ref := range []string{"pics/a b.png", "./pics/a%20b.png", filepath.Join(root, "pics", "a b.png")} {
		if data, err := ReadImage(root, ref); err != nil || !bytes.Equal(data, png) {
			t.Errorf("reading %s: %v", ref, err)
		}
	}
	for _, ref := range []string{"../other.png", "%2e%2e%2fother.png", "pics/../../other.png", "link.png",
		filepath.Join(base, "other.png"), ".hidden.png", "wrong.png", "big.png", "file:///pic.png", "https://example.org/pic.png", "test.svg"} {
		if _, err := ReadImage(root, ref); err == nil {
			t.Errorf("accepted %q", ref)
		}
	}
}
