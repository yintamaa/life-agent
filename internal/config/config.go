// Package config loads config.yaml.
package config

import (
	"fmt"
	"os"

	"gopkg.in/yaml.v3"

	"github.com/yintamaa/life-agent/internal/api"
	"github.com/yintamaa/life-agent/internal/connector/device"
	"github.com/yintamaa/life-agent/internal/connector/discord"
	"github.com/yintamaa/life-agent/internal/connector/enterprise"
	"github.com/yintamaa/life-agent/internal/connector/feishu"
	"github.com/yintamaa/life-agent/internal/connector/imessage"
	"github.com/yintamaa/life-agent/internal/connector/mail"
	"github.com/yintamaa/life-agent/internal/connector/qq"
	"github.com/yintamaa/life-agent/internal/connector/slack"
	"github.com/yintamaa/life-agent/internal/connector/telegram"
	"github.com/yintamaa/life-agent/internal/connector/wechat"
	"github.com/yintamaa/life-agent/internal/extension"
	"github.com/yintamaa/life-agent/internal/node"
	"github.com/yintamaa/life-agent/internal/triage"
	"github.com/yintamaa/life-agent/internal/work"
	"github.com/yintamaa/life-agent/pkg/reasoning"
)

// Config is the whole file.
type Config struct {
	Reasoning      reasoning.Defaults `yaml:"reasoning"`
	WorkflowPacks  []string           `yaml:"workflow_packs"`
	WorkflowGrants []work.PackGrant   `yaml:"workflow_grants"`
	Extensions     []extension.Config `yaml:"extensions"`

	WeCom    enterprise.WeComConfig    `yaml:"wecom"`
	DingTalk enterprise.DingTalkConfig `yaml:"dingtalk"`
	Listen   string                    `yaml:"listen"`
	DataDir  string                    `yaml:"data_dir"`
	Auth     api.AuthConfig            `yaml:"auth"`
	Triage   triage.Config             `yaml:"triage"`
	Feishu   feishu.Config             `yaml:"feishu"`
	WeChat   wechat.Config             `yaml:"wechat"`
	QQ       qq.Config                 `yaml:"qq"`
	Discord  discord.Config            `yaml:"discord"`
	Telegram telegram.Config           `yaml:"telegram"`
	Slack    slack.Config              `yaml:"slack"`
	IMessage imessage.Config           `yaml:"imessage"`
	Mail     []mail.Account            `yaml:"mail"`
	// Device accepts SMS and notifications reported by the Android app.
	Device device.Config `yaml:"device"`
	// Node runs agents in an independent process on the Hub machine.
	Node NodeConfig `yaml:"node"`
	// Agents are named presets (where / which CLI / standing instructions).
	Deliveries []work.DeliveryProfile `yaml:"deliveries"`
	Agents     []work.Preset          `yaml:"agents"`
	// Team bounds agent teams (a lead splitting work across presets).
	Team work.TeamConfig `yaml:"team"`
	Push PushConfig      `yaml:"push"`
	// Assistant is 小刺, the main session (work.AssistantConfig).
	Assistant work.AssistantConfig `yaml:"assistant"`
}

// PushConfig controls Web Push notifications.
type PushConfig struct {
	Disabled bool   `yaml:"disabled"`
	Subject  string `yaml:"subject"` // VAPID contact (mailto: or https URL)
}

// NodeConfig enables the managed local node.
type NodeConfig struct {
	Enabled     bool `yaml:"enabled"`
	node.Config `yaml:",inline"`
}

// Load reads and validates the file at path.
func Load(path string) (*Config, error) {
	b, err := os.ReadFile(path)
	if err != nil {
		return nil, err
	}
	return decodeConfig(b, path)
}

func decodeConfig(b []byte, path string) (*Config, error) {
	var c Config
	c.Node.Outside.Control = true // YAML may explicitly opt out of live session control.
	if err := yaml.Unmarshal(b, &c); err != nil {
		return nil, fmt.Errorf("%s: %w", path, err)
	}
	for runtime, value := range c.Reasoning {
		if !reasoning.Valid(runtime, value) {
			return nil, fmt.Errorf("reasoning.%s: invalid runtime or effort", runtime)
		}
	}
	if c.Listen == "" {
		c.Listen = "127.0.0.1:7788"
	}
	if c.DataDir == "" {
		c.DataDir = "data"
	}
	names := map[string]bool{}
	for i := range c.Agents {
		a := &c.Agents[i]
		if a.Runtime == "" {
			a.Runtime = work.DefaultRuntime
		}
		if a.Name == "" || a.Node == "" || a.Workspace == "" {
			return nil, fmt.Errorf("agent preset needs name, node and workspace: %q", a.Name)
		}
		if names[a.Name] {
			return nil, fmt.Errorf("duplicate agent preset %q", a.Name)
		}
		names[a.Name] = true
	}
	if c.Feishu.Enabled && c.Feishu.Personal != nil {
		if err := c.Feishu.Validate(names); err != nil {
			return nil, err
		}
	}
	if c.Team.Lead != "" && !names[c.Team.Lead] {
		return nil, fmt.Errorf("team.lead %q is not an agent preset", c.Team.Lead)
	}
	seen := map[string]bool{}
	for _, a := range c.Mail {
		if a.ID == "" || a.Host == "" || a.Username == "" {
			return nil, fmt.Errorf("mail account needs id, host and username: %+v", a.ID)
		}
		if seen[a.ID] {
			return nil, fmt.Errorf("duplicate mail account id %q", a.ID)
		}
		seen[a.ID] = true
	}
	return &c, nil
}

// NodeFile is the config of a standalone node (`lifeagent node`), e.g. on
// the work laptop, connecting to a remote hub.
type NodeFile struct {
	HubURL      string `yaml:"hub_url"` // e.g. https://mac-mini.<tailnet>.ts.net:8443
	Token       string `yaml:"token"`   // one of the hub's auth.tokens
	node.Config `yaml:",inline"`
}

// LoadNode reads a standalone node config.
func LoadNode(path string) (*NodeFile, error) {
	b, err := os.ReadFile(path)
	if err != nil {
		return nil, err
	}
	return decodeNode(b, path)
}

func decodeNode(b []byte, path string) (*NodeFile, error) {
	var c NodeFile
	c.Outside.Control = true // YAML may explicitly opt out of live session control.
	if err := yaml.Unmarshal(b, &c); err != nil {
		return nil, fmt.Errorf("%s: %w", path, err)
	}
	// An empty URL starts the local pairing panel without connecting.
	if c.DataDir == "" {
		c.DataDir = "data-node"
	}
	c.DataDir = node.ExpandHome(c.DataDir)
	return &c, nil
}
