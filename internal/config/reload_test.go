package config

import (
	"strings"
	"testing"

	"github.com/yintamaa/life-agent/internal/node"
)

func TestReloadNode(t *testing.T) {
	const first = `listen: "127.0.0.1:0"
data_dir: local
node:
  enabled: true
  name: same
  outside: {control: false, live_only: true, local_only: true}
  approval: {auto_allow_tools: []}
  workspaces: [{name: sample, path: /sample, local_tools: {codex: original}}]
`
	src, err := decodeConfig([]byte(first), "test")
	if err != nil {
		t.Fatal(err)
	}
	old, err := src.ReloadNode([]byte(first))
	if err != nil {
		t.Fatal(err)
	}
	changed := strings.Replace(first, "control: false, live_only: true, ", "", 1) +
		"  max_concurrent: 2\n  codex: {model: sample}\n"
	got, err := src.ReloadNode([]byte(changed))
	if err != nil || !got.Outside.Control || got.Outside.LiveOnly || !got.Outside.LocalOnly || got.Codex.Model != "sample" || got.MaxConcurrent != 2 || got.DataDir != "local/node" {
		t.Fatalf("expected defaults and live fields: %+v %v", got, err)
	}
	if err := node.LiveConfig(old, got); err != nil {
		t.Fatal(err)
	}
	if old.Outside.Control || !old.Outside.LiveOnly || old.Approval.AutoAllowTools == nil {
		t.Fatal("mutated the last good config or lost an explicit opt-out")
	}
	for _, data := range []string{
		"", "node:", "node: null", "listen: broken", first + "---\n" + first,
		first + "  name: duplicate", first + "  unknown: private-value",
		strings.Replace(first, "auto_allow_tools: []", "timeout: -3m", 1),
		strings.Replace(first, "auto_allow_tools: []", "timeout: null", 1),
		first + "  max_concurrent: null", first + "  outside: null",
		first + "  codex: {modle: private-value}", first + "  max_concurrent: -1",
		strings.Replace(first, "control: false", "control:", 1),
		strings.Replace(first, "control: false", "contorl: false", 1),
		strings.Replace(first, "control: false", "control: private-value", 1),
		strings.Replace(first, "local_only: true", "local_only: false", 1),
		strings.Replace(first, "enabled: true", "enabled: false", 1),
		strings.Replace(first, "name: same", "name: changed", 1),
		strings.Replace(first, "local\n", "elsewhere\n", 1),
		strings.Replace(first, "path: /sample", "path: /else", 1),
		strings.Replace(first, "original", "private-value", 1),
		strings.Replace(first, "auto_allow_tools: []", "auto_allow_tools: [Edit]", 1),
	} {
		next, err := src.ReloadNode([]byte(data))
		if err == nil {
			err = node.LiveConfig(old, next)
		}
		if err == nil || strings.Contains(err.Error(), "private-value") {
			t.Errorf("unsafe reload: %q, err = %v", data, err)
		}
	}
}

func TestReloadStandaloneNode(t *testing.T) {
	const first = "name: solo\nhub_url: https://example.invalid\ntoken: first\n"
	src, err := decodeNode([]byte(first), "test")
	if err != nil {
		t.Fatal(err)
	}
	valid := first + "outside: {control: false, live_only: true}\nmax_concurrent: 3\n"
	got, err := src.ReloadNode([]byte(valid))
	if err != nil || got.Outside.Control || !got.Outside.LiveOnly || got.MaxConcurrent != 3 || got.DataDir != "data-node" {
		t.Fatal(got, err)
	}
	if err := node.LiveConfig(src.Config, got); err != nil {
		t.Fatal(err)
	}
	for _, data := range []string{
		strings.Replace(first, "first", "private-value", 1),
		strings.Replace(first, "example", "private-value", 1),
		first + "node: {enabled: true}", first + "outside: {control: private-value}",
		first + "token: private-value", first + "outside: {control: null}",
	} {
		if _, err := src.ReloadNode([]byte(data)); err == nil || strings.Contains(err.Error(), "private-value") {
			t.Fatalf("must reject without disclosing values: %v", err)
		}
	}
}
