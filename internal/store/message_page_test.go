package store

import (
	"fmt"
	"reflect"
	"strings"
	"testing"
	"time"

	model "github.com/yintamaa/life-agent/pkg/channel"
)

func TestCalendarPreviewBeforeAndAfterTruncation(t *testing.T) {
	store, ctx := newStore(t), t.Context()
	if err := store.UpsertConversation(ctx, conv("room", model.KindGroup, "room")); err != nil {
		t.Fatal(err)
	}
	raw := `[日历] {"title":{"element_ids":["` + strings.Repeat("x", 140) + `"]},"summary":"项目周会"}`
	if err := store.IngestMessages(ctx, []model.Message{msg("event", "room", false, raw, time.Now())}); err != nil {
		t.Fatal(err)
	}
	var stored string
	if err := store.db.QueryRow(`SELECT last_preview FROM conversations WHERE id='x:room'`).Scan(&stored); err != nil || stored != "[日程] 项目周会" {
		t.Fatal(stored, err)
	}
	if _, err := store.db.Exec(`UPDATE conversations SET last_preview=substr(?,1,120) WHERE id='x:room'`, raw); err != nil {
		t.Fatal(err)
	}
	row, err := store.ConversationDetail(ctx, "x:room")
	if err != nil || row.LastPreview != stored || row.Unread != 1 {
		t.Fatal(row, err)
	}
	page, err := store.MessagePage(ctx, "x:room", time.Time{}, "", 10)
	if err != nil || len(page) != 1 || page[0].Text != raw {
		t.Fatal(page, err)
	}
}

func TestHistoryPagesWithSameMillisecond(t *testing.T) {
	s, ctx := newStore(t), t.Context()
	stamp := time.Now().Truncate(time.Millisecond)
	for _, id := range []string{"room", "elsewhere"} {
		if err := s.UpsertConversation(ctx, conv(id, model.KindGroup, "room")); err != nil {
			t.Fatal(err)
		}
	}
	batch := []model.Message{msg("foreign", "elsewhere", false, "other", stamp)}
	for i := range 121 {
		batch = append(batch, msg(fmt.Sprint(i), "room", false, fmt.Sprint(i), stamp))
	}
	if err := s.IngestMessages(ctx, batch); err != nil {
		t.Fatal(err)
	}
	before := ""
	var got []model.Message
	for i, n := range []int{50, 50, 21, 0} {
		rows, err := s.MessagePage(ctx, "x:room", time.Time{}, before, 50)
		if err != nil || len(rows) != n {
			t.Fatal(i, len(rows), err)
		}
		if n == 0 {
			break
		}
		got = append(rows, got...)
		before = rows[0].ID
		if i == 0 {
			if err := s.IngestMessages(ctx, []model.Message{msg("late", "room", false, "later", stamp)}); err != nil {
				t.Fatal(err)
			}
		}
	}
	for i, m := range got {
		if m.Text != fmt.Sprint(i) {
			t.Fatal(i, m)
		}
	}
	if rows, err := s.MessagePage(ctx, "x:room", time.Time{}, "x:foreign", 50); err != nil || len(rows) != 0 {
		t.Fatal(rows, err)
	}
	if rows, err := s.ListMessages(ctx, "x:room", stamp, 50); err != nil || len(rows) != 0 {
		t.Fatal(rows, err)
	}
}

func TestCacheHistoryPreservesConversationAndMedia(t *testing.T) {
	s, ctx := newStore(t), t.Context()
	if err := s.UpsertConversation(ctx, conv("room", model.KindGroup, "room")); err != nil {
		t.Fatal(err)
	}
	now := time.Now().Truncate(time.Millisecond)
	if err := s.IngestMessages(ctx, []model.Message{msg("latest", "room", false, "new", now)}); err != nil {
		t.Fatal(err)
	}
	before, err := s.GetConversation(ctx, "x:room")
	if err != nil {
		t.Fatal(err)
	}
	old := msg("old", "room", false, "@me", now.Add(-time.Second))
	old.ImageCount = 1
	old.ImageKeys = []string{"image"}
	old.Command = &model.OwnerCommand{}
	if err := s.CacheHistory(ctx, []model.Message{old, old}); err != nil {
		t.Fatal(err)
	}
	after, err := s.GetConversation(ctx, "x:room")
	if err != nil || !reflect.DeepEqual(before, after) {
		t.Fatal(err, after)
	}
	rows, err := s.MessagePage(ctx, before.ID, time.Time{}, "x:latest", 50)
	if err != nil || len(rows) != 1 || rows[0].ID != old.ID {
		t.Fatal(rows, err)
	}
	stored, err := s.MessageTarget(ctx, before, old.ID)
	if err != nil || len(stored.ImageKeys) != 1 || stored.ImageKeys[0] != "image" {
		t.Fatal(stored, err)
	}
}

func TestLarkCardHistoryUpgrade(t *testing.T) {
	s, ctx := newStore(t), t.Context()
	c := conv("cards", model.KindGroup, "cards")
	c.Source = "extension:larkx:larkx"
	c.ID = c.Source + ":cards"
	if err := s.UpsertConversation(ctx, c); err != nil {
		t.Fatal(err)
	}
	m := msg("card", "cards", false, `[卡片] Report {"body":`, time.Now().Truncate(time.Millisecond))
	m.ID, m.ConversationID, m.Source, m.Type = c.ID+":1", c.ID, c.Source, model.TypeCard
	if err := s.IngestMessages(ctx, []model.Message{m}); err != nil {
		t.Fatal(err)
	}
	before, err := s.ConversationDetail(ctx, c.ID)
	if err != nil {
		t.Fatal(err)
	}
	m.Text = "[卡片] Report\nDone"
	other := m
	other.Text = "[卡片] ignored"
	if err := s.CacheHistory(ctx, []model.Message{m, other}); err != nil {
		t.Fatal(err)
	}
	after, err := s.ConversationDetail(ctx, c.ID)
	if err != nil || after.LastPreview != m.Text || after.Unread != before.Unread {
		t.Fatal(after, err)
	}
	rows, err := s.MessagePage(ctx, c.ID, time.Time{}, "", 50)
	if err != nil || len(rows) != 1 || rows[0].Text != m.Text {
		t.Fatal(rows, err)
	}
}
