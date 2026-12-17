// Adapted from github.com/nwverse/persona/sdk/go/wire/wire_gen.go
// d8de80f70715088b81db0fc5806f0978044073bb, MIT, see LICENSE.
// Only fields used by the local process host are included.
package extension

import (
	"encoding/json"
	"time"
)

type Engines struct {
	// A range of hub build numbers (">=202611050000 <202701010000").
	Persona           string `json:"persona,omitempty"`
	ExtensionProtocol int    `json:"extension_protocol,omitempty"`
	PluginProtocol    int    `json:"plugin_protocol,omitempty"`
}

type Runtime struct {
	Mode    string            `json:"mode,omitempty"`
	Command json.RawMessage   `json:"command,omitempty"`
	Args    []string          `json:"args,omitempty"`
	Env     map[string]string `json:"env,omitempty"`
	RPC     string            `json:"rpc,omitempty"`
	HTTP    bool              `json:"http,omitempty"`
}

type ConnectorItem struct {
	ID           string   `json:"id"`
	Name         string   `json:"name"`
	Capabilities []string `json:"capabilities"`
}

type ExtensionInfo struct {
	ID      string `json:"id"`
	Version string `json:"version"`
	Dir     string `json:"dir,omitempty"`
	DataDir string `json:"data_dir,omitempty"`
}

type InitializeResult struct {
	Protocol int    `json:"protocol"`
	ID       string `json:"id"`
	Version  string `json:"version"`
}

type HubInfo struct {
	Build           int64          `json:"build"`
	ExtensionPoints map[string]int `json:"extension_points"`
	Role            string         `json:"role,omitempty"`
	Timezone        string         `json:"timezone,omitempty"`
	Locale          string         `json:"locale,omitempty"`
}

type ConnectorStatus struct {
	Account string `json:"account,omitempty"`
	State   string `json:"state"`
}

type ConnectorParams struct {
	Contribution string `json:"contribution"`
}

type ConnectorTool struct {
	Name        string          `json:"name"`
	Description string          `json:"description"`
	InputSchema json.RawMessage `json:"input_schema"`
}

type ConnectorTools struct {
	Tools []ConnectorTool `json:"tools,omitempty"`
}

type ConnectorCallParams struct {
	Contribution string          `json:"contribution"`
	Name         string          `json:"name"`
	Args         json.RawMessage `json:"args,omitempty"`
}

type ConnectorCallResult struct {
	Text string `json:"text,omitempty"`
}

type ConnectorChangesParams struct {
	Contribution string `json:"contribution"`
	Cursor       string `json:"cursor,omitempty"`
	Limit        int    `json:"limit,omitempty"`
}

type ConnectorChangesResult struct {
	Batches []ConnectorChatBatch `json:"batches,omitempty"`
	Next    string               `json:"next,omitempty"`
	More    bool                 `json:"more,omitempty"`
}

type ConnectorChatBatch struct {
	Source   string                    `json:"source,omitempty"`
	Chat     *ConnectorArchiveChat     `json:"chat,omitempty"`
	Messages []ConnectorArchiveMessage `json:"messages,omitempty"`
}

type ConnectorArchiveChat struct {
	ID    string `json:"id"`
	Name  string `json:"name"`
	Kind  string `json:"kind"`
	Bot   bool   `json:"bot,omitempty"`
	Muted bool   `json:"muted,omitempty"`
}

type ConnectorArchiveMessage struct {
	ID         string    `json:"id"`
	Position   string    `json:"position,omitempty"`
	SenderID   string    `json:"sender_id,omitempty"`
	SenderName string    `json:"sender_name,omitempty"`
	SenderType string    `json:"sender_type,omitempty"`
	Mine       bool      `json:"mine,omitempty"`
	Mentioned  bool      `json:"mentioned,omitempty"`
	Type       string    `json:"type,omitempty"`
	Text       string    `json:"text,omitempty"`
	At         time.Time `json:"at,omitzero"`
	Media      []string  `json:"media,omitempty"`
}

type ConnectorMediaParams struct {
	Contribution string `json:"contribution"`
	Ref          string `json:"ref"`
}

type ConnectorMedia struct {
	Mime string `json:"mime"`
	// Base64.
	Data string `json:"data"`
}
