package store

import (
	"errors"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/yintamaa/life-agent/internal/triage"
	"github.com/yintamaa/life-agent/pkg/channel"
	"github.com/yintamaa/life-agent/pkg/priority"
	"github.com/yintamaa/life-agent/pkg/todo"
)

func draftRequest(id string, from priority.Ref) (Task, map[string]any) {
	team := &Team{Role: TeamMain, Awaiting: true, Priorities: priority.Queue{Active: &from}}
	return Task{ID: id, Status: TaskRunning, Team: team}, map[string]any{"text": "平时回复请按两段式说明，保持格式平实好读。"}
}

func TestPriorityHandoffSurvivesScheduleChangeAndWithdrawal(t *testing.T) {
	ctx := t.Context()
	path := filepath.Join(t.TempDir(), "draft.db")
	eng, _ := triage.New(triage.Config{})
	open := func() *Store {
		db, err := Open(path, eng)
		if err != nil {
			t.Fatal(err)
		}
		return db
	}
	db := open()
	defer func() { db.Close() }()
	chat := conv("team", "group", "试验")
	chat.Source = prioritySource
	if err := db.UpsertConversation(ctx, chat); err != nil {
		t.Fatal(err)
	}
	now := time.Now()
	add := func(id, text string, sec int) {
		t.Helper()
		m := msg(id, "team", false, text, now.Add(time.Duration(sec-60)*time.Second))
		m.Source, m.SenderID, m.MentionsMe = chat.Source, "colleague", true
		if err := db.IngestMessages(ctx, []channel.Message{m}); err != nil {
			t.Fatal(err)
		}
	}
	read := func() PriorityRow {
		t.Helper()
		rows, err := db.Today(ctx, now)
		if err != nil || len(rows) != 1 {
			t.Fatalf("rows %v: %v", rows, err)
		}
		return rows[0]
	}
	add("first", "请今天14:00前确认上线方案", 1)
	first := read()
	add("change", "请明天16:00前确认上线方案", 2)
	task, ev := draftRequest("stale", priority.Ref{ID: first.ID, Revision: first.Revision})
	if err := db.CreatePriorityTask(ctx, task, ev); !errors.Is(err, ErrPriorityChanged) {
		t.Fatal("submitted stale version", err)
	}
	current := read()
	from := priority.Ref{ID: current.ID, Revision: current.Revision}
	task, ev = draftRequest("valid", from)
	if err := db.CreatePriorityTask(ctx, task, ev); err != nil {
		t.Fatal(err)
	}
	if rows, err := db.PersonalTodos(ctx); err != nil || len(rows) != 1 || len(rows[0].Tasks) != 1 || rows[0].Tasks[0].Request != 1 {
		t.Fatal("receipt missing from todo", rows, err)
	}
	add("change", "请明天16:00前确认上线方案", 2)
	add("withdraw", "取消：请明天16:00前确认上线方案", 3)
	db.Close()
	db = open()
	closed := read()
	if closed.Reason != "对方已撤销" || closed.State != "open" || closed.Handoff == nil || closed.Handoff.Revision != current.Revision || closed.Handoff.State != "working" || closed.Advice != "" {
		t.Fatal("withdrawal silently lost or changed the handoff", closed)
	}
	retry, again := draftRequest("repeat", priority.Ref{ID: closed.ID, Revision: closed.Revision})
	if err := db.CreatePriorityTask(ctx, retry, again); !errors.Is(err, ErrPriorityChanged) {
		t.Fatal("submitted withdrawn item", err)
	}
	if err := db.FinishPriority(ctx, task.ID, Team{Role: TeamMain}, from, 0); err != nil {
		t.Fatal(err)
	}
	if _, err := db.AppendTaskEvent(ctx, task.ID, "result", map[string]string{"text": "后来的答复"}, time.Now()); err != nil {
		t.Fatal(err)
	}
	if r := read().Handoff; r.State != "check" || r.Reply != 0 {
		t.Fatal("adopted unrelated reply", r)
	}
	if text, err := db.ReserveDigest(ctx, "digest", time.Now().Add(time.Second)); err == nil || !strings.Contains(err.Error(), "没有适合") || text != "" {
		t.Fatal("learned from a forwarded item", text, err)
	}
}

func TestPriorityHandoffConcurrentDevices(t *testing.T) {
	db := newStore(t)
	ctx := t.Context()
	p := todo.Change{ID: "home", Title: "发言材料"}
	if err := db.SavePersonal(ctx, p); err != nil {
		t.Fatal(err)
	}
	origin := priority.Ref{ID: p.ID, Personal: true, Revision: 1}
	var wg sync.WaitGroup
	results := make(chan error, 2)
	for _, name := range []string{"one", "two"} {
		wg.Go(func() {
			task, ev := draftRequest(name, origin)
			results <- db.CreatePriorityTask(ctx, task, ev)
		})
	}
	wg.Wait()
	close(results)
	successes := 0
	for err := range results {
		if err == nil {
			successes++
		} else if !errors.Is(err, ErrPrioritySent) {
			t.Fatal(err)
		}
	}
	tasks, err := db.ListTasks(ctx, "", 20)
	if err != nil || len(tasks) != 1 || successes != 1 {
		t.Fatal(successes, tasks, err)
	}
	p.Revision = 1
	p.Title = "发言材料改稿"
	if err := db.SavePersonal(ctx, p); err != nil {
		t.Fatal(err)
	}
	task, ev := draftRequest("after", priority.Ref{ID: p.ID, Personal: true, Revision: 2})
	if err := db.CreatePriorityTask(ctx, task, ev); !errors.Is(err, ErrPrioritySent) {
		t.Fatal("overlapping handoffs", err)
	}
	reply, err := db.AppendTaskEvent(ctx, tasks[0].ID, "result", map[string]string{"text": "已起草"}, time.Now())
	if err != nil {
		t.Fatal(err)
	}
	if err := db.FinishPriority(ctx, tasks[0].ID, Team{Role: TeamMain}, origin, reply); err != nil {
		t.Fatal(err)
	}
	items, err := db.Today(ctx, time.Now())
	if err != nil || len(items) != 1 || items[0].Revision == items[0].Handoff.Revision || items[0].Handoff.Reply != reply {
		t.Fatal(items, err)
	}
	if err := db.CreatePriorityTask(ctx, task, ev); err != nil {
		t.Fatal(err)
	}
	if err := db.FinishPriority(ctx, tasks[0].ID, Team{Role: TeamMain}, origin, reply); err != nil {
		t.Fatal(err)
	}
	items, err = db.Today(ctx, time.Now())
	if err != nil || len(items) != 1 || items[0].Handoff.Task != "after" || items[0].Handoff.Reply != 0 {
		t.Fatal("old result overwrote latest", items, err)
	}
}
