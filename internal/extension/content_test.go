package extension

import (
	"encoding/json"
	"testing"
	"time"

	model "github.com/yintamaa/life-agent/pkg/channel"
)

func TestArchivePriorityMention(t *testing.T) {
	ctx, db := t.Context(), database(t)
	archive := &Archive{pkg: &Package{Report: Report{ID: "larkx", Connector: ConnectorItem{ID: "larkx"}}}}
	for _, scenario := range []string{"legacy", "broadcast", "bot", "agent", "muted", "initial", "owner"} {
		var batch ConnectorChatBatch
		if err := json.Unmarshal([]byte(`{"chat":{"id":"team","kind":"group"},"messages":[{"id":"m","sender_id":"peer","text":"@Me 请确认上线方案","mentioned":true,"type":"TEXT"}]}`), &batch); err != nil {
			t.Fatal(err)
		}
		message := &batch.Messages[0]
		message.ID, message.At = scenario, time.Now()
		switch scenario {
		case "legacy":
			message.Mentioned = false
		case "broadcast":
			message.Text = "@所有人 请确认上线方案"
		case "bot":
			batch.Chat.ID, batch.Chat.Kind = "robot", "bot"
		case "agent":
			message.SenderType = "agent"
		case "muted":
			batch.Chat.Muted = true
		}
		if err := archive.ingest(ctx, db, batch, scenario == "initial"); err != nil {
			t.Fatal(err)
		}
	}
	items, err := db.PersonalTodos(ctx)
	if err != nil || len(items) != 1 || items[0].Advice != "decide" || items[0].Capture == nil || items[0].Capture.Text != "@Me 请确认上线方案" {
		t.Fatal(items, err)
	}
}

func TestContentRepair(t *testing.T) {
	ctx, db := t.Context(), database(t)
	a := &Archive{pkg: &Package{Report: Report{ID: "larkx", Connector: ConnectorItem{ID: "larkx"}}}}
	now := time.Now()
	batch := ConnectorChatBatch{Chat: &ConnectorArchiveChat{ID: "chat", Kind: "group"}, Messages: []ConnectorArchiveMessage{
		{ID: "sticker", Type: "TEXT", Text: "old", At: now},
		{ID: "post", Type: "POST", Text: "before[图片][图片]after", Media: []string{"one", "two"}, At: now.Add(time.Second)},
		{ID: "card", Type: "CARD", Text: "summary", At: now.Add(2 * time.Second)},
		{ID: "new", Type: "STICKER", Text: "sticker", Media: []string{"third"}, At: now.Add(3 * time.Second)},
	}}
	if err := a.ingest(ctx, db, batch, false); err != nil {
		t.Fatal(err)
	}
	inbox, err := db.Inbox(ctx, "all", nil, time.Time{}, "", 10)
	if err != nil || len(inbox) != 1 {
		t.Fatal("missing chat", err)
	}
	c := inbox[0].Conversation
	messages, err := db.ListMessages(ctx, c.ID, time.Time{}, 20)
	if err != nil || len(messages) != 4 || messages[1].ImageCount != 2 || messages[2].Type != model.TypeCard || messages[3].Type != model.TypeSticker || messages[3].ImageCount != 1 {
		t.Fatal("incorrect media types", err)
	}
	repair := model.Message{ID: messages[0].ID, ConversationID: c.ID, Type: model.TypeText}
	setContent(&repair, ConnectorArchiveMessage{Type: "STICKER", Media: []string{"original"}})
	bad := repair
	bad.ConversationID = "other"
	if err := db.RepairContent(ctx, a.ID(), []model.Message{bad}); err != nil {
		t.Fatal(err)
	}
	if m, err := db.MessageTarget(ctx, c, repair.ID); err != nil || m.ImageCount != 0 {
		t.Fatal("cross-chat repair")
	}
	for range 2 {
		if err := db.RepairContent(ctx, a.ID(), []model.Message{repair}); err != nil {
			t.Fatal(err)
		}
		repair.ImageKeys = []string{"changed"}
	}
	m, err := db.MessageTarget(ctx, c, repair.ID)
	if err != nil || m.Type != model.TypeSticker || m.Text != "old" || len(m.ImageKeys) != 1 || m.ImageKeys[0] != "original" {
		t.Fatal("invalid repair", err)
	}
	after, err := db.Inbox(ctx, "all", nil, time.Time{}, "", 10)
	if err != nil || len(after) != 1 || after[0].Unread != inbox[0].Unread {
		t.Fatal("unread count changed", err)
	}
}

func TestCalendarHistoryRepairsOnlyTypedPlaceholder(t *testing.T) {
	ctx, db := t.Context(), database(t)
	a := &Archive{pkg: &Package{Report: Report{ID: "larkx", Connector: ConnectorItem{ID: "larkx"}}}}
	now := time.Now().Add(-time.Second)
	const old = "[GENERAL_CALENDAR类型消息]"
	batch := ConnectorChatBatch{Chat: &ConnectorArchiveChat{ID: "room"}, Messages: []ConnectorArchiveMessage{
		{ID: "text", Type: "TEXT", Text: old, At: now.Add(-time.Second)},
		{ID: "card", Type: "GENERAL_CALENDAR", Text: old, At: now},
	}}
	if err := a.ingest(ctx, db, batch, false); err != nil {
		t.Fatal(err)
	}
	before, err := db.Inbox(ctx, "all", nil, time.Time{}, "", 10)
	if err != nil || len(before) != 1 || before[0].LastPreview != old {
		t.Fatal(before, err)
	}
	conv := before[0].Conversation
	const summary = "[日程] Team sync"
	for _, text := range []string{summary, "different"} {
		for _, wire := range batch.Messages {
			wire.Text = text
			m, ok := archiveMessage(conv, wire)
			if !ok {
				t.Fatal("invalid message")
			}
			if err := db.CacheHistory(ctx, []model.Message{m}); err != nil {
				t.Fatal(err)
			}
		}
	}
	after, err := db.Inbox(ctx, "all", nil, time.Time{}, "", 10)
	if err != nil || len(after) != 1 || after[0].LastPreview != summary || before[0].Unread != after[0].Unread {
		t.Fatal(after, err)
	}
	rows, err := db.ListMessages(ctx, conv.ID, time.Time{}, 10)
	if err != nil || len(rows) != 2 || rows[0].Text != old || rows[1].Text != summary {
		t.Fatal(rows, err)
	}
	if hits, err := db.Search(ctx, "Team sync", 10); err != nil || len(hits) != 1 {
		t.Fatal(hits, err)
	}
}
