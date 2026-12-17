package channel

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"testing"
	"time"
)

func TestOwnerCommandAndWireFormat(t *testing.T) {
	config := CommandConfig{Agent: "writer", Chats: []string{"room"}}
	msg := Message{Type: TypeText, SenderID: "user", Source: "private", Text: "/ai 改写", SentAt: time.Now(), ImageKeys: []string{"secret"}}
	config.Attach(&msg, "room", time.Time{}, "parent", "")
	if msg.Command != nil {
		t.Fatal("non-owner command")
	}
	msg.IsSelf = true
	config.Attach(&msg, "room", time.Time{}, "parent", "")
	if msg.Command == nil || msg.Command.ParentID != "private:parent" || msg.Command.Request != "改写" {
		t.Fatal(msg.Command)
	}
	data, err := json.Marshal(msg)
	if err != nil || strings.Contains(string(data), "secret") || strings.Contains(string(data), "private") || !strings.Contains(string(data), `"is_self":true`) {
		t.Fatal(string(data), err)
	}
}

type throttled struct{ error }

func (throttled) RetryAfter() time.Duration { return time.Minute }

func TestPoll(t *testing.T) {
	if RetryDelay(throttled{errors.New("busy")}, time.Second) != time.Minute {
		t.Fatal("ignored retry delay")
	}
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	status := &Status{}
	err := PollLoop(ctx, status, time.Hour, func(context.Context) error {
		if status.Snapshot().State != StateSyncing {
			t.Fatal(status.Snapshot())
		}
		cancel()
		return nil
	})
	if !errors.Is(err, context.Canceled) || status.Snapshot().State != StateOK || status.Snapshot().LastSyncAt == nil {
		t.Fatal(status.Snapshot(), err)
	}
}
