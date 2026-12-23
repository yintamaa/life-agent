package config

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/yintamaa/life-agent/internal/node"
	"github.com/yintamaa/life-agent/pkg/firststart"
)

func TestExampleConcurrency(t *testing.T) {
	hub, err := Load("../../config.example.yaml")
	if err != nil {
		t.Fatal(err)
	}
	standalone, err := LoadNode("../../node.example.yaml")
	if err != nil {
		t.Fatal(err)
	}
	if hub.Node.MaxConcurrent != 20 || standalone.MaxConcurrent != 20 {
		t.Fatalf("background limits: embedded %d, standalone %d", hub.Node.MaxConcurrent, standalone.MaxConcurrent)
	}
}

func TestMessagingConfig(t *testing.T) {
	sample, err := Load("../../config.example.yaml")
	if err != nil {
		t.Fatal(err)
	}
	if sample.Telegram.Enabled || sample.Telegram.Send || sample.Slack.Enabled || sample.Slack.Send || sample.WeCom.Enabled || sample.WeCom.Send || sample.DingTalk.Enabled || sample.DingTalk.Send || sample.IMessage.Enabled {
		t.Fatal("sample must keep additional accounts off by default")
	}
	path := filepath.Join(t.TempDir(), "config.yaml")
	if err := os.WriteFile(path, []byte(`
telegram: {enabled: true, token_env: TEST_TOKEN}
slack: {enabled: true, interval: 90s, channels: {D1: test}}
imessage: {enabled: true, path: custom.db, interval: 12s}
wecom: {enabled: true, bot_id_env: TEST_BOT}
dingtalk: {enabled: true, client_id_env: TEST_CLIENT}
device: {enabled: true, im_apps: {example.chat: Example}}
`), 0600); err != nil {
		t.Fatal(err)
	}
	c, err := Load(path)
	if err != nil {
		t.Fatal(err)
	}
	if !c.Telegram.Enabled || c.Telegram.TokenEnv != "TEST_TOKEN" || c.Slack.Interval != 90*time.Second || c.Slack.Channels["D1"] != "test" || c.IMessage.Path != "custom.db" || c.IMessage.Interval != 12*time.Second || c.WeCom.BotIDEnv != "TEST_BOT" || c.DingTalk.ClientIDEnv != "TEST_CLIENT" || c.Device.IMApps["example.chat"] != "Example" {
		t.Fatal("new connector config not parsed")
	}
}

func TestDefaultAgentRuntime(t *testing.T) {
	path := filepath.Join(t.TempDir(), "config.yaml")
	if err := os.WriteFile(path, []byte(`agents:
  - {name: default, node: local, workspace: repo}
  - {name: explicit, node: local, workspace: repo, runtime: claude-code}
`), 0600); err != nil {
		t.Fatal(err)
	}
	cfg, err := Load(path)
	if err != nil {
		t.Fatal(err)
	}
	if cfg.Agents[0].Runtime != "codex" || cfg.Agents[1].Runtime != "claude-code" {
		t.Fatal(cfg.Agents)
	}
}

func TestOutsideDefaults(t *testing.T) {
	path := filepath.Join(t.TempDir(), "config.yaml")
	for _, tc := range []struct {
		name, fields                string
		control, disabled, liveOnly bool
	}{
		{"omitted", "", true, false, false},
		{"partial", "outside: {live_only: true}", true, false, true},
		{"read only", "outside: {control: false}", false, false, false},
		{"disabled", "outside: {disabled: true, control: false}", false, true, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			write := func(body string) {
				t.Helper()
				if err := os.WriteFile(path, []byte(body), 0600); err != nil {
					t.Fatal(err)
				}
			}
			write("node:\n  enabled: true\n  " + tc.fields + "\n")
			hub, err := Load(path)
			if err != nil {
				t.Fatal(err)
			}
			write("hub_url: https://example.invalid\n" + tc.fields + "\n")
			remote, err := LoadNode(path)
			if err != nil {
				t.Fatal(err)
			}
			a, b := hub.Node.Outside, remote.Outside
			if a.Control != tc.control || b.Control != tc.control || a.Disabled != tc.disabled || b.Disabled != tc.disabled || a.LiveOnly != tc.liveOnly || b.LiveOnly != tc.liveOnly {
				t.Fatal(a, b)
			}
		})
	}
}

// A template can override a correct parser default. Exercise the actual
// starting configurations as well as hand-written YAML with omitted fields.
func TestOutsideStartupDefaults(t *testing.T) {
	check := func(t *testing.T, o node.OutsideConfig, embedded bool) {
		t.Helper()
		if o.Disabled || !o.Control || o.LiveOnly || o.LocalOnly != embedded || len(o.AgyACPWorkspaces) != 0 {
			t.Errorf("want discovery, history and supported live controls, local_only=%t, no ACP grants, got %+v", embedded, o)
		}
	}
	t.Run("bundle", func(t *testing.T) {
		cfg, err := Load("../../config.example.yaml")
		if err != nil {
			t.Fatal(err)
		}
		check(t, cfg.Node.Outside, true)
	})
	t.Run("standalone", func(t *testing.T) {
		cfg, err := LoadNode("../../node.example.yaml")
		if err != nil {
			t.Fatal(err)
		}
		check(t, cfg.Outside, false)
	})
	load := func(t *testing.T, raw []byte, err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
		cfg, err := decodeConfig(raw, "config.yaml")
		if err != nil {
			t.Fatal(err)
		}
		check(t, cfg.Node.Outside, true)
	}
	t.Run("source", func(t *testing.T) {
		raw, err := firststart.SourceConfig("/repo", func(firststart.Tool) (string, error) { return "", os.ErrNotExist })
		load(t, raw, err)
	})
	for _, tool := range firststart.Tools() {
		model := ""
		if tool.Command == "t3" {
			model = "chosen"
		}
		t.Run(tool.Command, func(t *testing.T) {
			raw, err := firststart.ConfigWithModel(tool.Command, "/repo", "/bin/tool", model)
			load(t, raw, err)
			_, raw, err = firststart.ProfileWithModel(tool.Command, "/repo", "/bin/tool", model)
			load(t, raw, err)
		})
	}
}

func TestPublicIntegrationExamples(t *testing.T) {
	const name = "../../config.example.yaml"
	defaults, err := Load(name)
	if err != nil {
		t.Fatal(err)
	}
	if len(defaults.Deliveries) != 0 || len(defaults.WorkflowPacks) != 0 || len(defaults.WorkflowGrants) != 0 {
		t.Fatal("external actions enabled by default")
	}
	raw, err := os.ReadFile(name)
	if err != nil {
		t.Fatal(err)
	}
	active := false
	lines := strings.Split(string(raw), "\n")
	for i, line := range lines {
		if strings.HasPrefix(line, "# deliveries:") || strings.HasPrefix(line, "# workflow_packs:") {
			active = true
		}
		if line == "" {
			active = false
		}
		if active {
			lines[i] = strings.TrimPrefix(line, "# ")
		}
	}
	file := filepath.Join(t.TempDir(), "config.yaml")
	if err = os.WriteFile(file, []byte(strings.Join(lines, "\n")), 0600); err != nil {
		t.Fatal(err)
	}
	cfg, err := Load(file)
	if err != nil {
		t.Fatal(err)
	}
	if len(cfg.Deliveries) != 1 || cfg.Deliveries[0].Adapter != "meegle" || cfg.Deliveries[0].Repo != "" || cfg.Deliveries[0].Agent != cfg.Agents[0].Name {
		t.Fatal("example must be local and match the Codex preset")
	}
	if len(cfg.WorkflowPacks) != 1 || len(cfg.WorkflowGrants) != 1 || cfg.WorkflowGrants[0].Provider != "meegle.cli@1" {
		t.Fatal("missing public CLI grant example")
	}
	if _, e := os.Stat(filepath.Join("../..", cfg.WorkflowPacks[0])); e != nil {
		t.Fatal(e)
	}
}
