// Package persona contains the subset of Persona Messaging v1 used by the
// Feishu connector. Adapted from nwverse/persona sdk/go/wire/wire_gen.go
// at d8de80f70715088b81db0fc5806f0978044073bb. MIT, see LICENSE.
package persona

import "time"

type MessagingSource struct {
	ID           string   `json:"id"`
	Capabilities []string `json:"capabilities,omitempty"`
}

type MessagingSources struct {
	Sources []MessagingSource `json:"sources"`
}

type MessagingStatus struct {
	Configured bool `json:"configured"`
	Connected  bool `json:"connected"`
	SignedIn   bool `json:"signed_in"`
}

type MessagingMe struct {
	Account string `json:"account"`
	UserID  string `json:"user_id"`
	Name    string `json:"name,omitempty"`
}

type MessagingConversation struct {
	ID   string `json:"id"`
	Name string `json:"name"`
	Kind string `json:"kind"`
}

type MessagingConversationPage struct {
	Account       string                  `json:"account,omitempty"`
	Conversations []MessagingConversation `json:"conversations"`
	NextCursor    string                  `json:"next_cursor,omitempty"`
}

type MessagingPerson struct {
	ID   string `json:"id,omitempty"`
	Name string `json:"name"`
	Kind string `json:"kind,omitempty"`
}

type MessagingReplyTo struct {
	ID         string `json:"id"`
	SenderName string `json:"sender_name,omitempty"`
	Summary    string `json:"summary"`
	Recalled   bool   `json:"recalled,omitempty"`
}

type MessagingMessage struct {
	ID        string            `json:"id"`
	Position  string            `json:"position"`
	CreatedAt time.Time         `json:"created_at,omitzero"`
	Sender    MessagingPerson   `json:"sender"`
	Mine      bool              `json:"mine"`
	ClientID  string            `json:"client_id,omitempty"`
	State     string            `json:"state,omitempty"`
	Parts     []MessagingPart   `json:"parts"`
	Text      string            `json:"text"`
	ReplyTo   *MessagingReplyTo `json:"reply_to,omitempty"`
	Edited    bool              `json:"edited,omitempty"`
	Recalled  bool              `json:"recalled,omitempty"`
	Private   bool              `json:"private,omitempty"`
	CanReply  *bool             `json:"can_reply,omitempty"`
}

type MessagingMessagePage struct {
	Account     string             `json:"account,omitempty"`
	Messages    []MessagingMessage `json:"messages"`
	HasNewer    bool               `json:"has_newer,omitempty"`
	NewerCursor string             `json:"newer_cursor,omitempty"`
	Topic       bool               `json:"topic,omitempty"`
}

type MessagingMessageAnswer struct {
	Account string           `json:"account,omitempty"`
	Message MessagingMessage `json:"message"`
}

type MessagingMediaSize struct {
	Media string `json:"media"`
}

type MessagingPart struct {
	Kind   string              `json:"kind"`
	Text   string              `json:"text,omitempty"`
	UserID string              `json:"user_id,omitempty"`
	Media  string              `json:"media,omitempty"`
	Poster *MessagingMediaSize `json:"poster,omitempty"`
}

type MessagingOutgoing struct {
	ClientID   string `json:"client_id"`
	Text       string `json:"text"`
	ReplyTo    string `json:"reply_to,omitempty"`
	Thread     bool   `json:"thread,omitempty"`
	ExpectUser string `json:"expect_user,omitempty"`
}

type MessagingSendReceipt struct {
	MessageID string `json:"message_id,omitempty"`
}
