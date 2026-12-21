package node

import (
	"context"
	"os"
	"path/filepath"
	"testing"
)

func TestCodexOutsideOrigin(t *testing.T) {
	for _, sample := range []struct {
		name, metadata string
		visible        bool
	}{
		{"typed", `"source":"vscode","thread_source":"subagent"`, false},
		{"camel", `"source":"cli","threadSource":"subAgent"`, false},
		{"source", `"source":"subagent"`, false},
		{"nested", `"source":{"subagent":{"thread_spawn":{"parent_thread_id":"abc"}}}`, false},
		{"manual-fork", `"source":"cli","thread_source":"user","forked_from_id":"abc"`, true},
		{"legacy", `"source":"vscode"`, true},
	} {
		t.Run(sample.name, func(t *testing.T) {
			scanner := fixture(t)
			scanner.init()
			path := scanner.codexRollout(tidLive)
			writeFile(t, path, `{"type":"session_meta","payload":{"id":"`+tidLive+`","cwd":"/demo",`+sample.metadata+`}}`+"\n")
			info, err := os.Stat(path)
			if err != nil {
				t.Fatal(err)
			}
			id := "codex:" + tidLive
			scanner.history = &outsideHistory{path: filepath.Join(t.TempDir(), "index.json"), entries: map[string]historyEntry{
				path: {ID: id, Cwd: "/demo", Size: info.Size(), UpdatedAt: info.ModTime()},
			}}
			files := make(map[string]outsideFile)
			scanner.scanCodex(context.Background(), files)
			if _, ok := files[id]; ok != sample.visible {
				t.Fatalf("live visible = %v", ok)
			}
			if visible := readHistoryEntry(path, "codex").ID != ""; visible != sample.visible {
				t.Fatalf("history visible = %v", visible)
			}
			if !scanner.refreshHistory(context.Background()) {
				t.Fatal("history scan failed")
			}
			if _, ok := scanner.history.entries[path]; ok != sample.visible {
				t.Fatalf("cached visible = %v", ok)
			}
		})
	}
}
