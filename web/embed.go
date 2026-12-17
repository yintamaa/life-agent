// Package web embeds the built SPA (web/dist) into the Go binary.
package web

import (
	"embed"
	"io/fs"
	"os"
	"strings"
)

//go:embed all:dist
var dist embed.FS

// Dist returns the built frontend, rooted at dist/.
func Dist() fs.FS {
	sub, err := fs.Sub(dist, "dist")
	if err != nil {
		panic(err)
	}
	if path := os.Getenv("LIFEAGENT_UX_PREVIEW"); path != "" {
		if root, err := os.OpenRoot(path); err == nil {
			return preview{base: sub, dir: root.FS()}
		}
	}
	return sub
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
