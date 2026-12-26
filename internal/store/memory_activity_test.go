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

func TestMemoryActivityOnlyLinksTheMatchingAnswer(t *testing.T) {
	ctx, s, now := t.Context(), newStore(t), time.Now()
	item := Knowledge{ID: "mem", State: "active", Updated: 44}
	ref := memory.Reference{ID: item.ID, Updated: item.Updated, Reason: "delivery"}
	for _, tc := range []struct {
		name, boundary, answer string
		want                   bool
	}{
		{"assistant", "state", "第一份答复", true},
		{"tool", "tool", "请看附件", true},
		{"error", "error", "其他答复", false},
		{"superseded", "memory_context", "其他答复", false},
		{"another", "user", "其他答复", false},
		{"cancelled", "cancelled", "其他答复", false},
		{"empty", "state", "   \n", false},
		{"control", "state", "```xiaoci\n{}\n```", false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			now = now.Add(time.Second)
			push := func(kind string, data any) int64 {
				t.Helper()
				seq, err := s.AppendTaskEvent(ctx, tc.name, kind, data, now)
				if err != nil {
					t.Fatal(err)
				}
				return seq
			}
			push("memory_context", map[string]any{"included": []memory.Reference{ref}})
			push(tc.boundary, map[string]string{"text": "something else"})
			first := push("result", map[string]string{"text": tc.answer})
			push("user", map[string]string{"text": "next"})
			push("result", map[string]string{"text": "unrelated"})
			got, err := s.RecentMemory(ctx, []Knowledge{item}, now)
			if err != nil {
				t.Fatal(err)
			}
			a := got[item.ID]
			if a.Task != tc.name || a.Reason != "delivery" || (tc.want && a.Reply != first) || (!tc.want && a.Reply != 0) {
				t.Fatal(a)
			}
		})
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
