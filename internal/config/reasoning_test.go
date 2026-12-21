package config

import (
	"errors"
	"os"
	"path/filepath"
	"slices"
	"testing"

	"github.com/yintamaa/life-agent/pkg/configedit"
	"github.com/yintamaa/life-agent/pkg/reasoning"
)

func TestReasoningEditor(t *testing.T) {
	path := filepath.Join(t.TempDir(), "settings.yaml")
	if err := os.WriteFile(path, []byte("node: {enabled: false}\n"), 0600); err != nil {
		t.Fatal(err)
	}
	startup, err := Load(path)
	if err != nil {
		t.Fatal(err)
	}
	var applied []reasoning.Defaults
	edit := Editor(path, startup, Live{Reasoning: func(d reasoning.Defaults) { applied = append(applied, d) }})
	before, err := edit(nil)
	if err != nil {
		t.Fatal(err)
	}
	fields := map[string][]string{}
	for _, f := range before.Fields {
		if f.Group == "reasoning" {
			if f.Pending || f.Value != "" || f.Kind != "choice" || f.Options[0] != "" {
				t.Fatal(f)
			}
			fields[f.Key] = f.Options
		}
	}
	if len(fields) != 3 || !slices.Contains(fields["reasoning.codex"], "persistent") || !slices.Contains(fields["reasoning.agy"], "none") || slices.Contains(fields["reasoning.claude-code"], "none") {
		t.Fatal(fields)
	}
	for _, bad := range []string{"claude-code", "agy", "traecli", "t3", "unknown"} {
		_, err = edit(&configedit.Change{Version: before.Version, Values: map[string]string{"reasoning." + bad: "ultra", "reasoning.codex": "high"}})
		if !errors.Is(err, configedit.ErrInvalid) || len(applied) != 0 {
			t.Fatalf("invalid request for %q updated state: %v", bad, err)
		}
	}
	change := &configedit.Change{Version: before.Version, Values: map[string]string{"reasoning.codex": "high", "reasoning.claude-code": "max", "reasoning.agy": "none"}}
	next, err := edit(change)
	if err != nil || len(applied) != 1 || applied[0]["agy"] != "none" {
		t.Fatal(err, applied)
	}
	for _, f := range next.Fields {
		if f.Group == "reasoning" && (f.Pending || f.Value != change.Values[f.Key]) {
			t.Fatal(f)
		}
	}
	if _, err = edit(change); !errors.Is(err, configedit.ErrConflict) || len(applied) != 1 {
		t.Fatal("stale save not rejected")
	}
	disk, err := Load(path)
	if err != nil || disk.Reasoning["codex"] != "high" {
		t.Fatal("lost on restart", err)
	}
	_, err = edit(&configedit.Change{Version: next.Version, Values: map[string]string{"reasoning.codex": ""}})
	if err != nil || len(applied) != 2 || applied[1]["codex"] != "" || applied[1]["claude-code"] != "max" || applied[0]["codex"] != "high" {
		t.Fatal("reset mutated another preference", err, applied)
	}
	if _, err = decodeConfig([]byte("reasoning: {claude-code: persistent}"), "bad"); err == nil {
		t.Fatal("invalid file accepted")
	}
}

func TestReasoningSaveLeavesExternalEditsPending(t *testing.T) {
	path := filepath.Join(t.TempDir(), "settings.yaml")
	if err := os.WriteFile(path, []byte("reasoning: {codex: high}\n"), 0600); err != nil {
		t.Fatal(err)
	}
	var running reasoning.Defaults
	edit := Editor(path, &Config{}, Live{Reasoning: func(d reasoning.Defaults) { running = d }})
	view, err := edit(nil)
	if err != nil {
		t.Fatal(err)
	}
	next, err := edit(&configedit.Change{Version: view.Version, Values: map[string]string{"reasoning.agy": "low"}})
	if err != nil || running["agy"] != "low" || running["codex"] != "" {
		t.Fatal("unexpected live values", err, running)
	}
	for _, f := range next.Fields {
		if f.Key == "reasoning.codex" && !f.Pending {
			t.Fatal("external edit should be pending")
		}
	}
}
