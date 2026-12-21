package config

import (
	"os"
	"path/filepath"
	"testing"
	"time"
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
