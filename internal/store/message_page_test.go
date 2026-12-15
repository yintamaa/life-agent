package store

import (
	"fmt"
	"reflect"
	"testing"
	"time"

	"github.com/yintamaa/life-agent/internal/model"
)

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
