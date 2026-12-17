package store

import (
	"database/sql"
	"errors"
	"testing"
	"time"

	"github.com/yintamaa/life-agent/internal/triage"
	"github.com/yintamaa/life-agent/pkg/priority"
)

func priorityBatch[Message any](messages ...Message) []Message { return messages }

func TestPrioritySeedOnce(t *testing.T) {
	ctx := t.Context()
	db := newStore(t)
	chat := conv("seed", "p2p", "测试")
	chat.Source = prioritySource
	if err := db.UpsertConversation(ctx, chat); err != nil {
		t.Fatal(err)
	}
	now := time.Now()
	message := msg("seed", "seed", true, "我来确认上线时间", now.Add(-time.Minute))
	message.Source = prioritySource
	if err := db.IngestMessages(ctx, priorityBatch(message)); err != nil {
		t.Fatal(err)
	}
	if _, err := db.db.Exec(`DELETE FROM priority_items; DELETE FROM cursors WHERE source='inbox' AND key='priority_seed_v2'`); err != nil {
		t.Fatal(err)
	}
	for _, count := range []int{1, 0} {
		if err := db.seedPriorities(); err != nil {
			t.Fatal(err)
		}
		rows, err := db.Priorities(ctx, now)
		if err != nil || len(rows) != count {
			t.Fatal(rows, err)
		}
		if _, err := db.db.Exec(`DELETE FROM priority_items`); err != nil {
			t.Fatal(err)
		}
	}
}

func TestPriorityLifecycle(t *testing.T) {
	ctx := t.Context()
	db := newStore(t)
	now := time.Now()
	chat := conv("work", "group", "发布")
	chat.Source = prioritySource
	if err := db.UpsertConversation(ctx, chat); err != nil {
		t.Fatal(err)
	}
	add := func(id, text string, self bool, seconds int) {
		message := msg(id, "work", self, text, now.Add(time.Duration(seconds-60)*time.Second))
		message.Source = prioritySource
		message.SenderID = "sender"
		message.MentionsMe = !self
		message.Type = "text"
		if err := db.IngestMessages(ctx, priorityBatch(message)); err != nil {
			t.Fatal(err)
		}
	}
	add("first", "请今天14:00前确认上线方案", false, 1)
	add("second", "请帮忙提交周报", false, 2)
	add("first", "请今天14:00前确认上线方案", false, 1)
	add("third", "我下午给你周报", true, 3)
	add("reply", "收到", true, 4)
	add("change", "请今天16:00前确认上线方案", false, 5)
	items, err := db.Priorities(ctx, now)
	if err != nil || len(items) != 3 {
		t.Fatalf("items=%+v %v", items, err)
	}
	var launch PriorityRow
	for _, item := range items {
		if item.ID == "x:first" {
			launch = item
		}
	}
	if launch.Revision != 2 || time.UnixMilli(launch.Due).Hour() != 16 || launch.Text != "请今天16:00前确认上线方案" {
		t.Fatal(launch)
	}
	if err := db.SetPriority(ctx, launch.ID, "later", 2, now); err != nil {
		t.Fatal(err)
	}
	if err := db.SetPriority(ctx, launch.ID, "done", 2, now); !errors.Is(err, sql.ErrNoRows) {
		t.Fatal("stale update", err)
	}
	for minutes, state := range map[int]string{30: "later", 61: "open"} {
		rows, err := db.Priorities(ctx, now.Add(time.Duration(minutes)*time.Minute))
		if err != nil || len(rows) != 3 {
			t.Fatal(rows, err)
		}
		for _, row := range rows {
			if row.ID == launch.ID && row.State != state {
				t.Fatal(row)
			}
		}
	}
	for index, state := range []string{"waiting", "done", "open"} {
		if err := db.SetPriority(ctx, launch.ID, state, int64(index+3), now); err != nil {
			t.Fatal(err)
		}
	}
	add("cancel", "取消：请今天16:00前确认上线方案", false, 6)
	rows, err := db.Priorities(ctx, now)
	if err != nil || len(rows) != 3 {
		t.Fatal(rows, err)
	}
	for _, row := range rows {
		if (row.ID == launch.ID) != (row.State == "done") {
			t.Fatal(row)
		}
	}
}

func TestPriorityAIRequiresEvidence(t *testing.T) {
	ctx := t.Context()
	db := newStore(t)
	chat := conv("ask", "group", "项目")
	chat.Source = prioritySource
	if err := db.UpsertConversation(ctx, chat); err != nil {
		t.Fatal(err)
	}
	now := time.Now()
	message := msg("ask", "ask", false, "最终方案今天能拿到吗", now.Add(-time.Minute))
	message.Source = prioritySource
	message.Type = "text"
	if err := db.IngestMessages(ctx, priorityBatch(message)); err != nil {
		t.Fatal(err)
	}
	batch, err := db.TriageBatch(ctx, prioritySource, now.Add(time.Second))
	if err != nil || len(batch) != 1 {
		t.Fatal(batch, err)
	}
	results := map[int]triage.Result{1: {Tier: "action", Reason: "有明确请求", Actions: []priority.Suggestion{{Line: 9, Quote: "最终方案"}, {Line: 1, Quote: "非原文"}, {Line: 1, Quote: "最终方案今天能拿到吗"}}}}
	if err := db.FinishTriage(ctx, prioritySource, batch, results, now); err != nil {
		t.Fatal(err)
	}
	rows, err := db.Priorities(ctx, now)
	if err != nil || len(rows) != 1 || rows[0].Title != message.Text {
		t.Fatal(rows, err)
	}
	if err := db.SetPriority(ctx, rows[0].ID, "done", rows[0].Revision, now); err != nil {
		t.Fatal(err)
	}
	message.ID = "bot"
	message.IsBot = true
	message.SentAt = now
	if err := db.IngestMessages(ctx, priorityBatch(message)); err != nil {
		t.Fatal(err)
	}
	batch, err = db.TriageBatch(ctx, prioritySource, now.Add(time.Second))
	if err != nil || len(batch) != 1 {
		t.Fatal(batch, err)
	}
	if err := db.FinishTriage(ctx, prioritySource, batch, results, now); err != nil {
		t.Fatal(err)
	}
	rows, err = db.Priorities(ctx, now)
	if err != nil || len(rows) != 1 || rows[0].State != "done" {
		t.Fatal(rows, err)
	}
}
