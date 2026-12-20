package work

import (
	"os"
	"path/filepath"
	"reflect"
	"slices"
	"testing"

	"github.com/yintamaa/life-agent/internal/node"
	"github.com/yintamaa/life-agent/pkg/firststart"
	"gopkg.in/yaml.v3"
)

// Discover tools from node configuration, independently of the assistant picker.
// No real executable, account or user workspace is used in this contract test.
func TestAgentEntryParity(t *testing.T) {
	root := t.TempDir()
	cfg := node.Config{Name: "local", DataDir: root, Workspaces: []node.Workspace{{Name: "repo", Path: root, Worktree: true}}}
	fields := reflect.ValueOf(&cfg).Elem()
	var want []string
	for i := range fields.NumField() {
		field := fields.Field(i)
		if field.Type() != reflect.TypeFor[node.RuntimeConfig]() {
			continue
		}
		key := fields.Type().Field(i).Tag.Get("yaml")
		path := filepath.Join(root, key)
		field.Set(reflect.ValueOf(node.RuntimeConfig{Enabled: true, Path: path}))
		command, model := key, ""
		switch key {
		case "claude_code":
			command = "claude"
		case "t3":
			model = "test-model"
		}
		tool, err := firststart.Select(command)
		if err != nil || tool.Key != key || tool.Runtime == "" {
			t.Fatalf("firststart mapping for %s: %+v, %v", key, tool, err)
		}
		want = append(want, tool.Runtime)
		data, err := firststart.ConfigWithModel(command, root, path, model)
		if err != nil {
			t.Fatal(err)
		}
		var profile struct {
			Node      node.Config
			Agents    []struct{ Name, Runtime, Workspace, Node string }
			Assistant struct{ Agent string }
		}
		if err := yaml.Unmarshal(data, &profile); err != nil {
			t.Fatal(err)
		}
		rc := reflect.ValueOf(profile.Node).Field(i).Interface().(node.RuntimeConfig)
		if !rc.Enabled || rc.Path != path || len(profile.Agents) != 1 || profile.Assistant.Agent == "" {
			t.Fatalf("%s: missing runtime or assistant in first-start config", key)
		}
		p := profile.Agents[0]
		if p.Name != profile.Assistant.Agent || p.Runtime != tool.Runtime || p.Node != profile.Node.Name ||
			len(profile.Node.Workspaces) != 1 || p.Workspace != profile.Node.Workspaces[0].Name {
			t.Fatalf("%s: assistant points to wrong preset: %+v", key, p)
		}
	}
	for _, file := range []string{"config.example.yaml", "node.example.yaml"} {
		data, err := os.ReadFile(filepath.Join("..", "..", file))
		if err != nil {
			t.Fatal(err)
		}
		var example map[string]any
		if err := yaml.Unmarshal(data, &example); err != nil {
			t.Fatal(err)
		}
		if file == "config.example.yaml" {
			example, _ = example["node"].(map[string]any)
		}
		for i := range fields.NumField() {
			if fields.Field(i).Type() == reflect.TypeFor[node.RuntimeConfig]() {
				key := fields.Type().Field(i).Tag.Get("yaml")
				if _, ok := example[key]; !ok {
					t.Errorf("%s missing %s", file, key)
				}
			}
		}
	}
	n, err := node.New(cfg, nil, "")
	if err != nil {
		t.Fatal(err)
	}
	info := n.Info(t.Context())
	if len(want) == 0 || len(info.Runtimes) != len(want) || len(assistantRuntimes(info, "repo")) != 0 {
		t.Fatalf("registration or failed detection: want %v, got %+v", want, info.Runtimes)
	}
	// Exercise availability independently of CLI installation. Preserve the
	// capability flags from the real node and leave its cached info untouched.
	info.Runtimes = slices.Clone(info.Runtimes)
	for i := range info.Runtimes {
		info.Runtimes[i].Error = ""
	}
	got := assistantRuntimes(info, "repo")
	slices.Sort(want)
	slices.Sort(got)
	if !slices.Equal(got, want) || len(assistantRuntimes(info, "other")) != 0 {
		t.Fatalf("assistant and Today: want %v in repo only, got %v", want, got)
	}
}
