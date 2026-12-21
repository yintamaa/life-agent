// Package sessionproject identifies a session's project on its own machine.
// Its result is for display only, never for execution or authorization.
package sessionproject

import (
	"io"
	"os"
	"path/filepath"
	"strings"
)

// Resolver groups one snapshot. Resolve configured workspaces first so their
// spelling wins on case-insensitive filesystems. The zero value is ready to use.
type Resolver struct {
	dirs  map[string]string
	roots []root
}

type root struct {
	path string
	info os.FileInfo
}

// Root returns the physical repository root or, outside Git, the directory
// itself. An empty result means the caller should keep the original location.
func (r *Resolver) Root(dir string) string {
	if !filepath.IsAbs(dir) {
		return ""
	}
	if path, ok := r.dirs[dir]; ok {
		return path
	}
	if r.dirs == nil {
		r.dirs = make(map[string]string)
	}
	path := r.resolve(dir)
	r.dirs[dir] = path
	return path
}

func (r *Resolver) resolve(dir string) string {
	// Resolve before walking up: a link may point into a different repository.
	path, err := filepath.EvalSymlinks(dir)
	if err != nil {
		return ""
	}
	if project := repository(path); project != "" {
		path = project
	}
	info, err := os.Stat(path)
	if err != nil || !info.IsDir() {
		return ""
	}
	// Case folding would merge distinct directories on case-sensitive volumes.
	for _, known := range r.roots {
		if os.SameFile(known.info, info) {
			return known.path
		}
	}
	r.roots = append(r.roots, root{path, info})
	return path
}

func repository(dir string) string {
	for {
		marker := filepath.Join(dir, ".git")
		info, err := os.Lstat(marker)
		if err == nil {
			if info.Mode().IsRegular() {
				if root := linkedWorktreeRoot(dir, marker); root != "" {
					return root
				}
			}
			// A nested checkout or submodule is its own project.
			return dir
		}
		if !os.IsNotExist(err) || filepath.Dir(dir) == dir {
			return ""
		}
		dir = filepath.Dir(dir)
	}
}

// Git writes "gitdir: <main>/.git/worktrees/<id>" for a linked checkout.
// Require a matching backlink. A stale pointer must not join unrelated repos.
func linkedWorktreeRoot(dir, marker string) string {
	link, ok := strings.CutPrefix(gitPointer(marker), "gitdir: ")
	if !ok || link == "" {
		return ""
	}
	if !filepath.IsAbs(link) {
		link = filepath.Join(dir, link)
	}
	worktrees := filepath.Dir(link)
	common := filepath.Dir(worktrees)
	if filepath.Base(worktrees) != "worktrees" || filepath.Base(common) != ".git" {
		return ""
	}
	back := gitPointer(filepath.Join(link, "gitdir"))
	if back == "" {
		return ""
	}
	if !filepath.IsAbs(back) {
		back = filepath.Join(link, back)
	}
	if filepath.Clean(back) != marker {
		// Git may have written the backlink through another name for this directory.
		parent, err := os.Stat(filepath.Dir(back))
		current, currentErr := os.Stat(dir)
		if filepath.Base(back) != ".git" || err != nil || currentErr != nil || !os.SameFile(parent, current) {
			return ""
		}
	}
	main, err := filepath.EvalSymlinks(filepath.Dir(common))
	if err != nil {
		return ""
	}
	return main
}

func gitPointer(path string) string {
	info, err := os.Lstat(path)
	if err != nil || !info.Mode().IsRegular() || info.Size() > 8192 {
		return ""
	}
	f, err := os.Open(path)
	if err != nil {
		return ""
	}
	defer f.Close()
	data, err := io.ReadAll(io.LimitReader(f, 8192))
	if err != nil {
		return ""
	}
	return strings.TrimSpace(string(data))
}
