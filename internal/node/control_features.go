package node

import (
	"slices"

	"github.com/yintamaa/life-agent/internal/node/agyterminal"
)

// Static capabilities belong to the transport. Session-specific owner input,
// the active turn and outstanding requests remain live, independently checked.
var channelFeatures = map[string][]string{
	"app-server":        {"images", "skills", "queue", "stream", "reconnect", "effort"},
	"peer":              {"relay", "reconnect"},
	agyChannel:          {"images", "stream", "resume", "reconnect"},
	agyterminal.Channel: {"terminal"},
}

func controlFor(channel string) *Control {
	return &Control{Channel: channel, Features: channelFeatures[channel]}
}

func (c *Control) supports(feature string) bool {
	return c != nil && slices.Contains(channelFeatures[c.Channel], feature)
}
