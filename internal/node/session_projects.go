package node

import (
	"io"
	"os"
	"path/filepath"
	"strings"
)

// Resolve on the reporting machine, outside the scanner lock. Multiple runtimes
// and history entries often share a directory. Do not spawn Git for every poll.
func setSessionProjects(list []OutsideSession) {
	roots := make(map[string]string)
	for i, session := range list {
		if !filepath.IsAbs(session.Cwd) {
			continue
		}
		dir := filepath.Clean(session.Cwd)
		root, found := roots[dir]
		if !found {
			root = sessionProject(dir)
			roots[dir] = root
		}
		list[i].ProjectRoot = root
	}
}

func sessionProject(dir string) string {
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
		return ""
	}
	return filepath.Dir(common)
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
