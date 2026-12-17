package extension

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"regexp"
	"slices"
	"strings"
	"time"

	model "github.com/yintamaa/life-agent/pkg/channel"
)

// MessageEmotions contains display metadata only. Never expose reacting accounts.
type MessageEmotions struct {
	Inline    []string       `json:"inline,omitempty"`
	Mine      []string       `json:"mine,omitempty"`
	Reactions map[string]int `json:"reactions,omitempty"`
}

var emotionKey = regexp.MustCompile(`^[a-zA-Z0-9_+-]{1,64}$`)

// Emotions accepts only a page already selected by the host, never arbitrary
// tool parameters or remote message IDs supplied by the browser.
func (a *Archive) Emotions(ctx context.Context, conv model.Conversation, page []model.Message) map[string]MessageEmotions {
	out := map[string]MessageEmotions{}
	s := a.live.Load()
	if s == nil || a.ID() != LarkxSource || conv.Source != a.ID() || !slices.Contains(a.pkg.Supported, "tools") || len(page) > 50 {
		return out
	}
	enc := base64.RawURLEncoding
	if conv.NativeID == "" || conv.ID != model.ConvID(a.ID(), enc.EncodeToString([]byte(conv.NativeID))) {
		return out
	}
	ids := make([]string, 0, len(page))
	known := make(map[string]model.Message)
	for _, row := range page {
		raw, ok := strings.CutPrefix(row.ID, conv.ID+":")
		if !ok || row.ConversationID != conv.ID {
			continue
		}
		id, err := enc.Strict().DecodeString(raw)
		if err != nil || len(id) == 0 || enc.EncodeToString(id) != raw {
			continue
		}
		known[string(id)] = row
		ids = append(ids, string(id))
	}
	if len(ids) == 0 {
		return out
	}
	ctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	const name = "larkx_message_emotions"
	var tools ConnectorTools
	if s.invoke(ctx, "connector.tools.list", ConnectorParams{Contribution: s.contribution}, &tools) != nil ||
		!slices.ContainsFunc(tools.Tools, func(t ConnectorTool) bool { return t.Name == name }) {
		return out
	}
	args, _ := json.Marshal(map[string]any{"chat": conv.NativeID, "message_ids": ids, "include_mine": a.ManualSend()})
	req := ConnectorCallParams{Contribution: s.contribution, Name: name, Args: args}
	var result ConnectorCallResult
	var values map[string]MessageEmotions
	if s.invoke(ctx, "connector.tools.call", req, &result) != nil || a.live.Load() != s ||
		len(result.Text) > 512<<10 || json.Unmarshal([]byte(result.Text), &values) != nil {
		return out
	}
	return filterEmotions(known, values)
}

func filterEmotions(known map[string]model.Message, values map[string]MessageEmotions) map[string]MessageEmotions {
	out := make(map[string]MessageEmotions, len(known))
	// A successful empty result clears reactions that were removed.
	for _, row := range known {
		out[row.ID] = MessageEmotions{}
	}
	for id, item := range values {
		row, ok := known[id]
		if !ok {
			continue
		}
		if len(item.Inline) != strings.Count(row.Text, "[表情]") || slices.ContainsFunc(item.Inline, func(k string) bool { return !emotionKey.MatchString(k) }) {
			item.Inline = nil
		}
		for k, n := range item.Reactions {
			if !emotionKey.MatchString(k) || n <= 0 {
				delete(item.Reactions, k)
			}
		}
		item.Mine = slices.DeleteFunc(item.Mine, func(k string) bool { return item.Reactions[k] <= 0 })
		if len(item.Inline) > 0 || len(item.Reactions) > 0 {
			out[row.ID] = item
		}
	}
	return out
}
