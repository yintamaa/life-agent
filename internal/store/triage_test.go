package store

import (
	"context"
	"database/sql"
	"path/filepath"
	"testing"
	"time"

	"github.com/yintamaa/life-agent/internal/triage"
	model "github.com/yintamaa/life-agent/pkg/channel"
)

func TestTriageOpenItems(t *testing.T) {
	ctx := context.Background()
	s := newStore(t)
	s.tri, _ = triage.New(triage.Config{VIP: []string{"VIP"}, MutePatterns: []string{"静音"}, Alert: triage.AlertConfig{ConversationPatterns: []string{"告警"}}})
	at := time.Now().Add(-time.Minute)
	for _, row := range []struct{ id, kind, title string }{
		{"dm", "p2p", "私聊"}, {"group", "group", "群"}, {"bot", "p2p", "机器人"}, {"vip", "group", "群"}, {"mute", "group", "静音"}, {"alert", "group", "告警"}, {"old", "group", "历史"},
	} {
		if err := s.UpsertConversation(ctx, conv(row.id, row.kind, row.title)); err != nil {
			t.Fatal(err)
		}
		m := msg(row.id, row.id, false, "测试", at)
		m.IsBot = row.id == "bot"
		m.AlreadyRead = row.id == "old"
		if row.id == "vip" || row.id == "mute" {
			m.SenderName = "VIP"
		}
		if err := s.IngestMessages(ctx, []model.Message{m}); err != nil {
			t.Fatal(err)
		}
	}
	counts, err := s.Counts(ctx)
	if err != nil || counts["needs"] != 2 || counts["noise"] != 2 || counts["fyi"] != 1 || counts["alert"] != 1 {
		t.Fatal(counts, err)
	}
	sources, err := s.SourceCounts(ctx)
	if err != nil || sources["x"]["fyi"] != 1 {
		t.Fatal(sources, err)
	}
	batch, err := s.TriageBatch(ctx, "x", time.Now())
	if err != nil || len(batch) != 3 {
		t.Fatal(batch, err)
	}
	if err := s.MarkRead(ctx, "x:dm", at); err != nil {
		t.Fatal(err)
	}
	if err := s.MarkDone(ctx, "x:bot", at); err != nil {
		t.Fatal(err)
	}
	// Same timestamp, different message. A late model downgrade must lose.
	follow := msg("new", "group", false, "请确认", at)
	follow.MentionsMe = true
	if err := s.IngestMessages(ctx, []model.Message{follow, msg("more", "vip", false, "其他", at)}); err != nil {
		t.Fatal(err)
	}
	results := map[int]triage.Result{}
	for _, item := range batch {
		results[item.Input.Index] = triage.Result{Tier: "fyi", Reason: "仅需知悉"}
	}
	if err := s.FinishTriage(ctx, "x", batch, results, time.Now()); err != nil {
		t.Fatal(err)
	}
	for id, want := range map[string]string{"dm": "fyi", "bot": "", "group": "action", "vip": "action", "mute": "noise", "alert": "", "old": ""} {
		c, err := s.ConversationDetail(ctx, "x:"+id)
		if err != nil || c.Tier != want || c.NeedsAttention != (want == "action") {
			t.Fatalf("%s: %+v %v", id, c, err)
		}
	}
	b, err := s.TriageBatch(ctx, "x", time.Now())
	if err != nil || len(b) != 1 || b[0].ID != "x:group" {
		t.Fatal(b, err)
	}
	if err := s.IngestMessages(ctx, []model.Message{msg("mine", "group", true, "收到", time.Now())}); err != nil {
		t.Fatal(err)
	}
	if err := s.FinishTriage(ctx, "x", b, results, time.Now()); err != nil {
		t.Fatal(err)
	}
	c, err := s.ConversationDetail(ctx, "x:group")
	if err != nil || c.Tier != "" || c.NeedsAttention {
		t.Fatal(c, err)
	}
}

func TestTriageRetryAndContext(t *testing.T) {
	ctx := context.Background()
	s := newStore(t)
	if err := s.UpsertConversation(ctx, conv("dm", "p2p", "私聊")); err != nil {
		t.Fatal(err)
	}
	for i := range 10 {
		if err := s.IngestMessages(ctx, []model.Message{msg(string(rune('a'+i)), "dm", false, "问题", time.Now().Add(time.Duration(i-15)*time.Second))}); err != nil {
			t.Fatal(err)
		}
	}
	now := time.Now()
	b, err := s.TriageBatch(ctx, "x", now)
	if err != nil || len(b) != 1 || !b[0].Incomplete || len(b[0].Input.Lines) != 8 {
		t.Fatal(b, err)
	}
	if err := s.FinishTriage(ctx, "x", b, nil, now); err != nil {
		t.Fatal(err)
	}
	if wait, err := s.TriageBatch(ctx, "x", now); err != nil || len(wait) != 0 {
		t.Fatal(wait, err)
	}
	b, err = s.TriageBatch(ctx, "x", now.Add(11*time.Minute))
	if err != nil || len(b) != 1 || b[0].Mode != "retry" {
		t.Fatal(b, err)
	}
	if err := s.FinishTriage(ctx, "x", b, map[int]triage.Result{1: {Tier: "noise", Reason: "消息过多"}}, now); err != nil {
		t.Fatal(err)
	}
	c, err := s.ConversationDetail(ctx, "x:dm")
	if err != nil || !c.NeedsAttention || c.TriageMode != "rule" {
		t.Fatal(c, err)
	}
}

func TestTriageUpgrade(t *testing.T) {
	path := filepath.Join(t.TempDir(), "existing.db")
	db, err := sql.Open("sqlite", path)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec(schema + `INSERT INTO conversations(id,source,platform,native_id,kind,needs_attention,last_message_at)
VALUES ('x:open','x','feishu','open','p2p',1,123),('x:done','x','feishu','done','p2p',0,123)`); err != nil {
		t.Fatal(err)
	}
	db.Close()
	engine, _ := triage.New(triage.Config{})
	for range 2 {
		s, err := Open(path, engine)
		if err != nil {
			t.Fatal(err)
		}
		for id, want := range map[string]string{"x:open": "action", "x:done": ""} {
			row, err := s.ConversationDetail(context.Background(), id)
			if err != nil || row.Tier != want {
				t.Fatal(row, err)
			}
		}
		s.Close()
	}
}
