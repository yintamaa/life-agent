// Package web embeds the built SPA (web/dist) into the Go binary.
package web

import (
	"embed"
	"io/fs"
	"os"
	"regexp"
	"strings"
)

//go:embed all:dist
var dist embed.FS

// Embedded returns only the files shipped in this executable.
func Embedded() fs.FS {
	sub, err := fs.Sub(dist, "dist")
	if err != nil {
		panic(err)
	}
	return sub
}

// Dist returns the frontend served by the Hub, including any local preview.
func Dist() fs.FS {
	sub := Embedded()
	if path := os.Getenv("LIFEAGENT_UX_PREVIEW"); path != "" {
		if root, err := os.OpenRoot(path); err == nil {
			return preview{base: sub, dir: root.FS()}
		}
	}
	return sub
}

// PreviewEnabled reports whether a local directory can override the bundle.
func PreviewEnabled(files fs.FS) bool {
	_, ok := files.(preview)
	return ok
}

// Local preview can publish a verified bundle without restarting running agents.
// Other installations keep the embedded files. Only Vite output is overlaid.
type preview struct {
	base fs.FS
	dir  fs.FS
}

func (p preview) Open(name string) (fs.File, error) {
	if name == "index.html" || (strings.HasPrefix(name, "assets/index-") &&
		(strings.HasSuffix(name, ".css") || strings.HasSuffix(name, ".js")) &&
		strings.Count(name, "/") == 1 && fs.ValidPath(name)) {
		if f, err := p.dir.Open(name); err == nil {
			return f, nil
		}
	}
	return p.base.Open(name)
}

// Entry identifies the current Vite build. A plain backend build made from
// a fresh checkout may contain only dist/.gitkeep. Never replace a working
// frontend with an incomplete bundle during a Hub handover.
func Entry(files fs.FS) string {
	data, err := fs.ReadFile(files, "index.html")
	if err != nil {
		return ""
	}
	var script string
	style := false
	assets := regexp.MustCompile(`(?:href|src)="(?:\.)?/(assets/index-[a-zA-Z0-9_-]+\.(?:js|css))"`)
	for _, match := range assets.FindAllSubmatch(data, -1) {
		path := string(match[1])
		info, err := fs.Stat(files, path)
		if err != nil || !info.Mode().IsRegular() || info.Size() == 0 {
			return ""
		}
		if strings.HasSuffix(path, ".js") {
			script = path
		} else {
			style = true
		}
	}
	if !style {
		return ""
	}
	return script
}
