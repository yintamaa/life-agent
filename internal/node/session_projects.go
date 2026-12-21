package node

import "github.com/yintamaa/life-agent/pkg/sessionproject"

// Resolve on the reporting machine, outside the scanner lock. Use a fresh
// snapshot so a moved symlink is rechecked on the next scan.
func setSessionProjects(list []OutsideSession, workspaces ...Workspace) {
	var projects sessionproject.Resolver
	for _, ws := range workspaces {
		projects.Root(ws.Path)
	}
	for i := range list {
		list[i].ProjectRoot = projects.Root(list[i].Cwd)
	}
}
