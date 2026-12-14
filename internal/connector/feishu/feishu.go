// Package feishu provides the optional, explicitly configured Messaging v1 service.
// Persona process connectors are registered separately by internal/extension.
package feishu

import "time"

type Config struct {
	Personal     *PersonalConfig `yaml:"personal"`
	Commands     CommandConfig   `yaml:"commands"`
	Enabled      bool            `yaml:"enabled"`
	Name         string          `yaml:"name"`
	PollInterval time.Duration   `yaml:"poll_interval"`
	ChatLimit    int             `yaml:"chat_limit"` // how many most-active chats to track
	Send         bool            `yaml:"send"`
}
