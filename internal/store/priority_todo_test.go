package store

import (
	"database/sql"
	"errors"
	"path/filepath"
	"testing"
	"time"

	"github.com/yintamaa/life-agent/internal/triage"
	"github.com/yintamaa/life-agent/pkg/channel"
	"github.com/yintamaa/life-agent/pkg/priority"
	"github.com/yintamaa/life-agent/pkg/todo"
)

func TestChatTodoLifecycle(t *testing.T) {
	ctx := t.Context()
	path := filepath.Join(t.TempDir(), "chat.db")
	engine, _ := triage.New(triage.Config{})
	open := func() *Store {
		db, err := Open(path, engine)
		if err != nil {
			t.Fatal(err)
		}
		return db
	}
	db := open()
	defer func() { db.Close() }()
	chat := conv("team", "group", "设计组")
	chat.Source = prioritySource
	if err := db.UpsertConversation(ctx, chat); err != nil {
		t.Fatal(err)
	}
	now := time.Now()
	add := func(id, text string, seconds int) {
		t.Helper()
		message := msg(id, "team", false, text, now.Add(time.Duration(seconds-60)*time.Second))
		message.Source, message.SenderID, message.MentionsMe = chat.Source, "colleague", true
		if err := db.IngestMessages(ctx, []channel.Message{message}); err != nil {
			t.Fatal(err)
		}
	}
	read := func() todo.Item {
		t.Helper()
		items, err := db.PersonalTodos(ctx)
		if err != nil || len(items) != 1 || items[0].Capture == nil || items[0].ID != "message:x:first" {
			t.Fatal(items, err)
		}
		return items[0]
	}
	add("first", "请今天14:00前确认上线方案", 1)
	first := read()
	add("first", "请今天14:00前确认上线方案", 1)
	add("next", "请明天15:00前确认上线方案", 2)
	if err := db.SavePersonal(ctx, first.Change); !errors.Is(err, sql.ErrNoRows) {
		t.Fatal("stale edit", err)
	}
	revised := read()
	if revised.Source != chat.Title || revised.Revision != 2 || revised.Due != now.Add(-58*time.Second).AddDate(0, 0, 1).Format(time.DateOnly) || time.UnixMilli(revised.Capture.Due).Hour() != 15 {
		t.Fatal(revised)
	}
	if err := db.SavePersonal(ctx, todo.Change{ID: "message:x:next", Title: "重复加入", Conversation: chat.ID}); !errors.Is(err, ErrAlreadyCollected) {
		t.Fatal(err)
	}
	revised.Title, revised.Due = "核对发布窗口", "2027-01-18"
	if err := db.SavePersonal(ctx, revised.Change); err != nil {
		t.Fatal(err)
	}
	add("update", "请明天16:00前确认上线方案", 3)
	if edited := read(); edited.Title != revised.Title || edited.Due != revised.Due || edited.Capture.Due != 0 {
		t.Fatal(edited)
	}
	add("withdraw", "取消：请明天16:00前确认上线方案", 4)
	if edited := read(); edited.Done || edited.Capture.Reason != "对方已撤销" {
		t.Fatal(edited)
	}
	for _, state := range []string{"later", "waiting", "ignored", "open", "done"} {
		current := read()
		if err := db.SetPriority(ctx, current.Capture.ID, state, current.Capture.Revision, now); err != nil {
			t.Fatal(err)
		}
		if err := db.SavePersonal(ctx, current.Change); !errors.Is(err, sql.ErrNoRows) {
			t.Fatal("stale checklist update", err)
		}
		if next := read(); next.Done != (state == "done" || state == "ignored") {
			t.Fatal(state, next)
		}
	}
	db.Close()
	db = open()
	recovered := read()
	if !recovered.Done {
		t.Fatal("completion lost on restart")
	}
	recovered.Done = false
	if err := db.SavePersonal(ctx, recovered.Change); err != nil {
		t.Fatal(err)
	}
	rows, err := db.Today(ctx, now)
	if err != nil || len(rows) != 1 || rows[0].State != "open" || !rows[0].Automatic || rows[0].Title != revised.Title {
		t.Fatal(rows, err)
	}
}

func TestDailyBriefCaptureBoundary(t *testing.T) {
	ctx := t.Context()
	db := newStore(t)
	now := time.Now()
	for _, chat := range []channel.Conversation{conv("dm", "p2p", "对接"), conv("team", "group", "组内"), conv("alert", "group", "告警"), conv("push", "p2p", "手机")} {
		chat.Platform = channel.PlatformSlack
		if chat.ID == "x:push" {
			chat.Platform = channel.PlatformNotification
		}
		if err := db.UpsertConversation(ctx, chat); err != nil {
			t.Fatal(err)
		}
	}
	bot := msg("bot", "dm", false, "请确认机器人通知", now)
	bot.IsBot = true
	backfill := msg("read", "dm", false, "请确认旧记录", now)
	backfill.AlreadyRead = true
	if err := db.IngestMessages(ctx, []channel.Message{
		bot, backfill, msg("alert", "alert", true, "我来处理告警", now),
		msg("old", "dm", false, "请确认之前的需求", now.Add(-48*time.Hour)),
		msg("future", "dm", false, "请确认未来的需求", now.Add(time.Hour)),
		msg("push", "push", false, "请确认这条通知", now),
		msg("group", "team", false, "请确认设计稿", now),
		msg("negative", "dm", false, "不用帮忙提交周报了", now),
		msg("ask", "dm", false, "紧急，请确认上线方案", now),
		msg("pledge", "team", true, "我明天给你报告", now),
	}); err != nil {
		t.Fatal(err)
	}
	if err := db.SavePersonal(ctx, todo.Change{ID: "mine", Title: "报销", Due: now.AddDate(0, 0, -1).Format(time.DateOnly)}); err != nil {
		t.Fatal(err)
	}
	items, err := db.PersonalTodos(ctx)
	if err != nil || len(items) != 3 {
		t.Fatal(items, err)
	}
	rows, err := db.Today(ctx, now)
	if err != nil || len(rows) != 3 || !rows[0].Personal || rows[0].Rank != 0 || rows[1].ID != "x:ask" || rows[1].Rank != 1 || rows[2].ID != "x:pledge" {
		t.Fatal(rows, err)
	}
	inbox, err := db.Priorities(ctx, now)
	if err != nil || len(inbox) != 2 {
		t.Fatal(inbox, err)
	}
}

func TestPriorityUpgradeDoesNotImportHistory(t *testing.T) {
	ctx := t.Context()
	path := filepath.Join(t.TempDir(), "history.db")
	engine, _ := triage.New(triage.Config{})
	db, err := Open(path, engine)
	if err != nil {
		t.Fatal(err)
	}
	chat := conv("legacy", "p2p", "讨论")
	chat.Source = prioritySource
	if err := db.UpsertConversation(ctx, chat); err != nil {
		t.Fatal(err)
	}
	now := time.Now()
	message := msg("existing", "legacy", true, "我来确认上线时间", now.Add(-time.Minute))
	message.Source = prioritySource
	message.AlreadyRead = true
	if err := db.IngestMessages(ctx, []channel.Message{message}); err != nil {
		t.Fatal(err)
	}
	if err := db.SavePersonal(ctx, todo.Change{ID: "mine", Title: "保留原有清单"}); err != nil {
		t.Fatal(err)
	}
	if _, err := db.db.Exec(`DROP TABLE priority_items; DELETE FROM cursors WHERE key='priority_seed_v2';` + prioritySchema); err != nil {
		t.Fatal(err)
	}
	if err := db.Close(); err != nil {
		t.Fatal(err)
	}
	reopened, err := Open(path, engine)
	if err != nil {
		t.Fatal(err)
	}
	defer reopened.Close()
	past := msg("past", "legacy", false, "请确认后续排期", now.Add(-time.Second))
	past.Source = prioritySource
	if err := reopened.CacheHistory(ctx, []channel.Message{past}); err != nil {
		t.Fatal(err)
	}
	rows, err := reopened.Priorities(ctx, now)
	if err != nil || len(rows) != 1 || rows[0].Automatic || rows[0].ID != message.ID {
		t.Fatal(rows, err)
	}
	todos, err := reopened.PersonalTodos(ctx)
	if err != nil || len(todos) != 1 || todos[0].ID != "mine" {
		t.Fatal(todos, err)
	}
}

func TestPriorityPrivateAcceptance(t *testing.T) {
	for _, scenario := range []string{"accept", "group", "topic", "late", "read", "bot", "history", "ack", "disabled", "other", "same-time"} {
		t.Run(scenario, func(t *testing.T) {
			ctx, db := t.Context(), newStore(t)
			chat := conv("dm", "p2p", "需求")
			if scenario == "group" {
				chat.Kind = "group"
			}
			if err := db.UpsertConversation(ctx, chat); err != nil {
				t.Fatal(err)
			}
			at := time.Now().Add(-20 * time.Minute)
			offer := msg("offer", "dm", false, "今天的清单谁能帮忙整理一下？", at)
			offer.SenderID = "a"
			reply := msg("reply", "dm", true, "好的，我来处理", at.Add(time.Minute))
			switch scenario {
			case "late":
				reply.SentAt = at.Add(11 * time.Minute)
			case "read":
				offer.AlreadyRead = true
			case "bot":
				offer.IsBot = true
			case "ack":
				reply.Text = "收到"
			case "disabled":
				if err := db.SetCursor(ctx, "inbox", "auto_todo", "off"); err != nil {
					t.Fatal(err)
				}
			case "other":
				reply.IsSelf = false
			case "same-time":
				reply.SentAt = at
			}
			ingest := db.IngestMessages
			if scenario == "history" {
				ingest = db.CacheHistory
			}
			if err := ingest(ctx, []channel.Message{offer}); err != nil {
				t.Fatal(err)
			}
			if rows, err := db.Today(ctx, time.Now()); err != nil || len(rows) != 0 {
				t.Fatal("unassigned work", rows, err)
			}
			if scenario == "topic" {
				if err := db.IngestMessages(ctx, []channel.Message{msg("topic", "dm", false, "晚上聚餐", at.Add(15*time.Second))}); err != nil {
					t.Fatal(err)
				}
			}
			if err := db.IngestMessages(ctx, []channel.Message{reply, reply}); err != nil {
				t.Fatal(err)
			}
			rows, err := db.Today(ctx, time.Now())
			if err != nil {
				t.Fatal(err)
			}
			if scenario != "accept" && scenario != "disabled" {
				if len(rows) != 0 {
					t.Fatal(rows)
				}
				return
			}
			if len(rows) != 1 || rows[0].ID != offer.ID || rows[0].Acceptance != reply.Text ||
				rows[0].Text != offer.Text || rows[0].Automatic != (scenario == "accept") || rows[0].Advice != "prepare" {
				t.Fatal(rows)
			}
			if scenario == "accept" {
				if err := db.SavePersonal(ctx, todo.Change{ID: "message:" + reply.ID, Title: reply.Text, Conversation: chat.ID}); !errors.Is(err, ErrAlreadyCollected) {
					t.Fatal(err)
				}
				todos, err := db.PersonalTodos(ctx)
				if err != nil || len(todos) != 1 || todos[0].Capture == nil || todos[0].Capture.Acceptance != reply.Text {
					t.Fatal(todos, err)
				}
			}
		})
	}
}

func TestPriorityManualCollection(t *testing.T) {
	ctx, db := t.Context(), newStore(t)
	chat := conv("manual", "p2p", "测试")
	if err := db.UpsertConversation(ctx, chat); err != nil {
		t.Fatal(err)
	}
	if err := db.SetCursor(ctx, "inbox", "auto_todo", "off"); err != nil {
		t.Fatal(err)
	}
	at := time.Now().Add(-time.Minute)
	request := msg("first", "manual", false, "请今天14:00前确认排期", at)
	request.SenderID = "sender"
	if err := db.IngestMessages(ctx, []channel.Message{request}); err != nil {
		t.Fatal(err)
	}
	change := todo.Change{ID: "message:" + request.ID, Title: "确认排期", Conversation: chat.ID, Due: at.Format(time.DateOnly)}
	if err := db.SavePersonal(ctx, change); err != nil {
		t.Fatal(err)
	}
	read := func(state string) PriorityRow {
		t.Helper()
		rows, err := db.Today(ctx, time.Now())
		if err != nil || len(rows) != 1 || rows[0].Automatic || rows[0].State != state || rows[0].Title != change.Title || rows[0].TodoID != change.ID {
			t.Fatal(rows, err)
		}
		return rows[0]
	}
	first := read("open")
	if first.Due == 0 || first.Advice != "decide" {
		t.Fatal(first)
	}
	if err := db.SetPriority(ctx, first.ID, "waiting", first.Revision, at); err != nil {
		t.Fatal(err)
	}
	read("waiting")
	change.Revision, change.Done = 2, true
	if err := db.SavePersonal(ctx, change); err != nil {
		t.Fatal(err)
	}
	done := read("done")
	if err := db.SetPriority(ctx, done.ID, "ignored", done.Revision, at); err != nil {
		t.Fatal(err)
	}
	ignored := read("ignored")
	request.ID, request.Text, request.SentAt = "x:repeat", "请今天16:00前确认排期", at.Add(time.Second)
	if err := db.IngestMessages(ctx, []channel.Message{request}); err != nil {
		t.Fatal(err)
	}
	read("ignored")
	if err := db.SetPriority(ctx, ignored.ID, "open", ignored.Revision, at); err != nil {
		t.Fatal(err)
	}
	read("open")
	todos, err := db.PersonalTodos(ctx)
	if err != nil || len(todos) != 1 || todos[0].Done || todos[0].Capture == nil || !todos[0].Capture.Manual {
		t.Fatal(todos, err)
	}
}

func TestPriorityAIAdvice(t *testing.T) {
	ctx, db := t.Context(), newStore(t)
	chat := conv("work", "p2p", "材料")
	chat.Source = prioritySource
	if err := db.UpsertConversation(ctx, chat); err != nil {
		t.Fatal(err)
	}
	now := time.Now()
	for index, text := range []string{"明细能出一版吗", "预算那边等你点头", "附件能出一版吗", "要点能列一版吗"} {
		message := msg(text, "work", false, text, now.Add(time.Duration(index-10)*time.Second))
		message.Source = prioritySource
		if err := db.IngestMessages(ctx, []channel.Message{message}); err != nil {
			t.Fatal(err)
		}
	}
	batch, err := db.TriageBatch(ctx, prioritySource, now.Add(time.Second))
	if err != nil || len(batch) != 1 {
		t.Fatal(batch, err)
	}
	result := map[int]triage.Result{1: {Tier: "action", Reason: "需要处理", Actions: []priority.Suggestion{
		{Line: 1, Quote: "要点能列一版吗", Advice: "send"},
		{Line: 2, Quote: "附件能出一版吗"},
		{Line: 3, Quote: "预算那边等你点头", Advice: "decide"},
		{Line: 4, Quote: "明细能出一版吗", Advice: "prepare"},
	}}}
	if err := db.FinishTriage(ctx, prioritySource, batch, result, now); err != nil {
		t.Fatal(err)
	}
	items, err := db.PersonalTodos(ctx)
	if err != nil || len(items) != 1 || items[0].Title != "明细能出一版吗" || items[0].Advice != "prepare" {
		t.Fatal(items, err)
	}
	rows, err := db.Today(ctx, now)
	if err != nil || len(rows) != 3 {
		t.Fatal(rows, err)
	}
	edited := items[0].Change
	edited.Title = "签字确认"
	if err := db.SavePersonal(ctx, edited); err != nil {
		t.Fatal(err)
	}
	items, err = db.PersonalTodos(ctx)
	if err != nil || items[0].Advice != "decide" {
		t.Fatal(items, err)
	}
}

func TestPriorityDelayedAI(t *testing.T) {
	for _, scenario := range []string{"enabled", "before", "after", "incomplete", "legacy"} {
		t.Run(scenario, func(t *testing.T) {
			ctx, db := t.Context(), newStore(t)
			chat := conv("later", "p2p", "资料")
			chat.Source = prioritySource
			if err := db.UpsertConversation(ctx, chat); err != nil {
				t.Fatal(err)
			}
			if scenario == "before" {
				if err := db.SetCursor(ctx, "inbox", "auto_todo", "off"); err != nil {
					t.Fatal(err)
				}
			}
			now := time.Now()
			message := msg("draft", "later", false, "明细能出一版吗", now.Add(-time.Second))
			message.Source = prioritySource
			if err := db.IngestMessages(ctx, []channel.Message{message}); err != nil {
				t.Fatal(err)
			}
			batch, err := db.TriageBatch(ctx, prioritySource, now.Add(time.Second))
			if err != nil || len(batch) != 1 {
				t.Fatal(batch, err)
			}
			if scenario == "legacy" {
				if _, err := db.db.Exec(`ALTER TABLE priority_candidates DROP COLUMN can_capture`); err != nil {
					t.Fatal(err)
				}
				if err := db.migratePriorityTodos(); err != nil {
					t.Fatal(err)
				}
			}
			value := "on"
			if scenario == "after" {
				value = "off"
			}
			if err := db.SetCursor(ctx, "inbox", "auto_todo", value); err != nil {
				t.Fatal(err)
			}
			batch[0].Incomplete = scenario == "incomplete"
			result := map[int]triage.Result{1: {Tier: "action", Reason: "需要处理", Actions: []priority.Suggestion{
				{Line: 1, Quote: message.Text, Advice: "prepare"},
			}}}
			if err := db.FinishTriage(ctx, prioritySource, batch, result, now); err != nil {
				t.Fatal(err)
			}
			rows, err := db.Today(ctx, now)
			if err != nil || len(rows) != 1 || rows[0].Automatic != (scenario == "enabled") {
				t.Fatal(rows, err)
			}
		})
	}
}
