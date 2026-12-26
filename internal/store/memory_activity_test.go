package store

import (
	"testing"
	"time"

	"github.com/yintamaa/life-agent/pkg/memory"
)

func TestMemoryActivityCountsOnlyVisibleCurrentVersions(t *testing.T) {
	ctx, s := t.Context(), newStore(t)
	now := time.Now()
	active := Knowledge{ID: "live", Updated: 15, State: "active"}
	moved := Knowledge{ID: "old", Updated: 14, State: "archive"}
	appendReceipt := func(task, kind string, at time.Time, ref memory.Reference) {
		t.Helper()
		if _, err := s.AppendTaskEvent(ctx, task, kind, map[string]any{"included": []memory.Reference{ref, ref, {ID: "other", Updated: 15}, {ID: moved.ID, Updated: moved.Updated}}}, at); err != nil {
			t.Fatal(err)
		}
	}
	ref := memory.Reference{ID: active.ID, Updated: active.Updated}
	appendReceipt("expired", "memory_context", now.AddDate(0, 0, -7), ref)
	appendReceipt("newer", "memory_context", now.Add(-time.Minute), ref)
	appendReceipt("older", "memory_context", now.Add(-2*time.Minute), ref)
	appendReceipt("future", "memory_context", now.Add(time.Hour), ref)
	appendReceipt("not-a-receipt", "user", now, ref)
	appendReceipt("changed", "memory_context", now, memory.Reference{ID: active.ID, Updated: active.Updated - 1})
	got, err := s.RecentMemory(ctx, []Knowledge{active, moved}, now)
	if err != nil || len(got) != 1 || got[active.ID] != (MemoryActivity{Updated: active.Updated, Task: "newer", Count: 2, At: now.Add(-time.Minute).UnixMilli()}) {
		t.Fatal(got, err)
	}
	active.Updated++
	if got, err = s.RecentMemory(ctx, []Knowledge{active}, now); err != nil || len(got) > 0 {
		t.Fatal(got, err)
	}
}

func TestMemoryPreferencesFilterBeforeLimit(t *testing.T) {
	ctx, s := t.Context(), newStore(t)
	entry, err := s.SaveKnowledge(ctx, Knowledge{Title: "语言", Kind: "偏好", Body: "中文", State: "active"})
	if err != nil {
		t.Fatal(err)
	}
	if _, err = s.db.Exec(`WITH RECURSIVE nos(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM nos WHERE n<151)
INSERT INTO knowledge SELECT 'p'||n,'语言','中文','偏好','workspace','','active',?+n FROM nos`, entry.Updated); err != nil {
		t.Fatal(err)
	}
	if got, err := s.PersonalPreferenceCount(ctx); err != nil || got != 1 {
		t.Fatal(got, err)
	}
	for _, filter := range []KnowledgeFilter{{State: "active", PersonalPreferences: true}, {State: "active", ID: entry.ID, Query: "语言"}} {
		items, err := s.ListKnowledge(ctx, filter)
		if err != nil || len(items) != 1 || items[0].ID != entry.ID {
			t.Fatal(err, len(items))
		}
	}
}
