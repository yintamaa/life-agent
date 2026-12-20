package node

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestCodexResumeEffort(t *testing.T) {
	catalog := ModelCatalog{Default: "first", Effort: "high", Models: []ModelOption{
		{ID: "first", Efforts: []string{"low", "high"}, DefaultEffort: "low"},
		{ID: "other", Efforts: []string{"medium", "high"}, DefaultEffort: "medium"},
		{ID: "incomplete", Efforts: []string{"low"}, DefaultEffort: "high"},
	}}
	for model, want := range map[string]string{"": "high", "first": "high", "other": "medium", "unknown": "", "incomplete": ""} {
		if got := catalog.ResumeEffort(model); got != want {
			t.Errorf("model %q got %q, want %q", model, got, want)
		}
	}
	catalog.Effort = "unsupported"
	if catalog.ResumeEffort("") != "low" {
		t.Error("unsupported override must not mask the model default")
	}
}

func TestNativeModelCatalog(t *testing.T) {
	path := filepath.Join(t.TempDir(), "codex")
	script := `#!/bin/sh
test "$1" = app-server || exit 1
while read -r line; do
 case "$line" in
 *initialized*) ;;
 *initialize*) echo '{"id":1,"result":{}}' ;;
 *model/list*next*) echo '{"id":3,"result":{"data":[{"id":"second"},{"id":"hidden","hidden":true}]}}' ;;
 *model/list*) echo '{"method":"notice"}'
 echo '{"id":2,"result":{"data":[{"model":"first","displayName":"First","isDefault":true,"supportedReasoningEfforts":[{"reasoningEffort":"low"}]}],"nextCursor":"next"}}' ;;
 *config/read*) echo '{"id":4,"result":{"config":{"model":"second","model_reasoning_effort":"high","secret":"do-not-return"}}}' ;;
 esac
done`
	if err := os.WriteFile(path, []byte(script), 0700); err != nil {
		t.Fatal(err)
	}
	n := &Node{cfg: Config{Codex: RuntimeConfig{Path: path}}}
	c := n.Models(t.Context(), "codex")
	if c.Default != "second" || c.Effort != "high" || len(c.Models) != 2 || len(c.Models[0].Efforts) != 1 || c.Models[0].Efforts[0] != "low" {
		t.Fatalf("catalog: %+v", c)
	}
	if n.SupportsCodexEffort("first", "high") || !n.SupportsCodexEffort("first", "low") {
		t.Fatal("model effort mismatch")
	}
	b, _ := json.Marshal(c)
	if strings.Contains(string(b), "do-not-return") {
		t.Fatal("config leaked")
	}
}
