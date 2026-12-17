package store

import (
	"path/filepath"
	"strconv"
	"testing"
	"time"

	"github.com/yintamaa/life-agent/internal/triage"
	model "github.com/yintamaa/life-agent/pkg/channel"
)

func TestMessageRulesIngestReplayAndRecovery(t *testing.T) {
	ctx := t.Context()
	path := filepath.Join(t.TempDir(), "hub.db")
	tri, _ := triage.New(triage.Config{})
	open := func() *Store {
		s, err := Open(path, tri)
		if err != nil {
			t.Fatal(err)
		}
		return s
	}
	s := open()
	defer func() { s.Close() }()
	for _, id := range []string{"a", "b"} {
		if err := s.UpsertConversation(ctx, conv(id, "group", "test")); err != nil {
			t.Fatal(err)
		}
	}
	template := Template{ID: "flow", TemplateSpec: TemplateSpec{Kind: Workflow, Name: "triage", Steps: []Step{{Agent: "lead", Instruction: "triage"}}}}
	if err := s.SaveTemplate(ctx, template); err != nil {
		t.Fatal(err)
	}
	spec := MessageRuleSpec{TemplateID: "flow", ConversationID: "x:a", MentionOnly: true, Keyword: "p0", CooldownMinutes: 1}
	rule, err := s.AddMessageRule(ctx, spec)
	if err != nil {
		t.Fatal(err)
	}
	if _, err = s.AddMessageRule(ctx, spec); err == nil {
		t.Fatal("duplicate rule")
	}
	incoming := func(id string) model.Message {
		m := msg(id, "a", false, "P0 check", time.Now())
		m.MentionsMe = true
		return m
	}
	var msgs []model.Message
	for _, id := range []string{"history", "bot", "seen", "system", "wrong", "source", "notMentioned", "miss", "future", "hit", "cooldown", "self"} {
		m := incoming(id)
		switch id {
		case "history":
			m.SentAt = m.SentAt.Add(-time.Minute)
		case "self":
			m.IsSelf = true
		case "bot":
			m.IsBot = true
		case "seen":
			m.AlreadyRead = true
		case "system":
			m.Type = model.TypeSystem
		case "wrong":
			m.ConversationID = "x:b"
		case "source":
			m.Source = "other"
		case "notMentioned":
			m.MentionsMe = false
		case "miss":
			m.Text = "P1"
		case "future":
			m.SentAt = m.SentAt.Add(time.Hour)
		}
		msgs = append(msgs, m)
	}
	// A bad item rolls back the whole batch, including the matched run and cooldown.
	bad := incoming("bad")
	bad.ConversationID = "x:missing"
	if err := s.IngestMessages(ctx, append(msgs, bad)); err == nil {
		t.Fatal("expected rollback")
	}
	if runs, err := s.WorkflowRuns(ctx, false); err != nil || len(runs) != 0 {
		t.Fatal(runs, err)
	}
	if err := s.IngestMessages(ctx, msgs); err != nil {
		t.Fatal(err)
	}
	s.Close()
	s = open()
	rules, err := s.MessageRules(ctx)
	if err != nil || len(rules) != 1 || rules[0].Triggered != 1 || rules[0].Cooled != 1 || rules[0].LastTriggeredAt == nil {
		t.Fatal(rules, err)
	}
	if err := s.IngestMessages(ctx, msgs); err != nil {
		t.Fatal(err)
	}
	runs, err := s.WorkflowRuns(ctx, false)
	if err != nil || len(runs) != 1 || runs[0].State != RunWaiting || runs[0].Trigger.RuleID != rule.ID || runs[0].Trigger.MessageID != "x:hit" || runs[0].Steps[0].TaskID != "" {
		t.Fatal(runs, err)
	}
	rules, err = s.MessageRules(ctx)
	if err != nil || rules[0].Cooled != 1 {
		t.Fatal("duplicates entered matching", rules, err)
	}
	if err := s.DeleteTemplate(ctx, "flow"); err != nil {
		t.Fatal(err)
	}
	if rules, err := s.MessageRules(ctx); err != nil || len(rules) != 0 {
		t.Fatal(rules, err)
	}
	if r, err := s.WorkflowRun(ctx, runs[0].ID); err != nil || r.Steps[0].Instruction != "triage" {
		t.Fatal(r, err)
	}
}

func TestPauseRuleAndBoundReviewQueue(t *testing.T) {
	s := newStore(t)
	ctx := t.Context()
	if err := s.UpsertConversation(ctx, conv("a", "p2p", "chat")); err != nil {
		t.Fatal(err)
	}
	flow := Template{ID: "f", TemplateSpec: TemplateSpec{Kind: Workflow, Name: "test", Steps: []Step{{Agent: "lead", Instruction: "test"}}}}
	if err := s.SaveTemplate(ctx, flow); err != nil {
		t.Fatal(err)
	}
	rule, err := s.AddMessageRule(ctx, MessageRuleSpec{TemplateID: flow.ID, ConversationID: "x:a", Keyword: "test"})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := s.SetRulePaused(ctx, rule.ID, true); err != nil {
		t.Fatal(err)
	}
	if err := s.IngestMessages(ctx, []model.Message{msg("paused", "a", false, "test", time.Now())}); err != nil {
		t.Fatal(err)
	}
	late := msg("late", "a", false, "test", time.Now())
	if _, err := s.SetRulePaused(ctx, rule.ID, false); err != nil {
		t.Fatal(err)
	}
	msgs := []model.Message{late}
	for i := range maxPendingPerRule + 2 {
		msgs = append(msgs, msg(strconv.Itoa(i), "a", false, "test", time.Now()))
	}
	if err := s.IngestMessages(ctx, msgs); err != nil {
		t.Fatal(err)
	}
	rules, err := s.MessageRules(ctx)
	if err != nil || rules[0].Triggered != maxPendingPerRule || rules[0].Overflow != 2 || rules[0].Cooled != 0 {
		t.Fatal(rules, err)
	}
	if count, err := s.WaitingWorkflows(ctx); err != nil || count != maxPendingPerRule {
		t.Fatal(count, err)
	}
	runs, err := s.WorkflowRuns(ctx, false)
	if err != nil {
		t.Fatal(err)
	}
	runs[0].State = RunCancelled
	if err := s.SaveRun(ctx, &runs[0]); err != nil {
		t.Fatal(err)
	}
	if err := s.IngestMessages(ctx, []model.Message{msg("after", "a", false, "test", time.Now())}); err != nil {
		t.Fatal(err)
	}
	if rules, err = s.MessageRules(ctx); err != nil || rules[0].Triggered != maxPendingPerRule+1 {
		t.Fatal(rules, err)
	}
}

func TestWorkflowHistoryScopeBeforeLimit(t *testing.T) {
	s := newStore(t)
	ctx := t.Context()
	for i := range 55 {
		r := WorkflowRun{ID: strconv.Itoa(i), State: RunDone, ConversationID: "loud", TemplateID: "busy"}
		if i == 2 {
			r.TemplateID = "scheduled"
		}
		if i == 0 {
			r.ConversationID = "quiet"
		}
		if i == 1 {
			r.State = RunDraft
		}
		if err := s.SaveRun(ctx, &r); err != nil {
			t.Fatal(err)
		}
	}
	for _, tc := range []struct {
		filter WorkflowFilter
		want   int
	}{
		{WorkflowFilter{Template: "scheduled"}, 1},
		{WorkflowFilter{Conversation: "quiet", Template: "busy", Include: "2"}, 1},
		{WorkflowFilter{Conversation: "loud", Template: "scheduled", Include: "0"}, 1},
		{WorkflowFilter{Conversation: "quiet", Template: "scheduled", Include: "0"}, 0},
		{WorkflowFilter{Include: "0"}, 52},
		{WorkflowFilter{Include: "54"}, 51},
	} {
		if rows, err := s.FilterWorkflowHistory(ctx, tc.filter); err != nil || len(rows) != tc.want {
			t.Fatal(tc, len(rows), err)
		}
	}
	if runs, err := s.WorkflowHistory(ctx, "quiet"); err != nil || len(runs) != 1 || runs[0].ID != "0" {
		t.Fatal(len(runs), err)
	}
	if runs, err := s.WorkflowHistory(ctx, "loud"); err != nil || len(runs) != 51 {
		t.Fatal(len(runs), err)
	}
}

func TestNotificationsNeedExplicitKeywordRule(t *testing.T) {
	ctx := t.Context()
	s := newStore(t)
	c := conv("app", "p2p", "App")
	c.Platform = model.PlatformNotification
	if err := s.UpsertConversation(ctx, c); err != nil {
		t.Fatal(err)
	}
	flow := Template{ID: "f", TemplateSpec: TemplateSpec{Kind: Workflow, Name: "check", Steps: []Step{{Agent: "lead", Instruction: "review"}}}}
	if err := s.SaveTemplate(ctx, flow); err != nil {
		t.Fatal(err)
	}
	spec := MessageRuleSpec{ConversationID: c.ID, TemplateID: "f", Keyword: "P0"}
	if _, err := s.AddMessageRule(ctx, spec); err == nil {
		t.Fatal("silent notification subscription")
	}
	spec.IncludeBots, spec.MentionOnly, spec.Keyword = true, true, ""
	if _, err := s.AddMessageRule(ctx, spec); err == nil {
		t.Fatal("unscoped bot subscription")
	}
	spec.MentionOnly, spec.Keyword = false, "P0"
	if _, err := s.AddMessageRule(ctx, spec); err != nil {
		t.Fatal(err)
	}
	trigger := msg("hit", "app", false, "P0", time.Now())
	trigger.IsBot = true
	echo := trigger
	echo.ID, echo.IsSelf = "x:echo", true
	if err := s.IngestMessages(ctx, []model.Message{trigger, echo}); err != nil {
		t.Fatal(err)
	}
	runs, err := s.WorkflowRuns(ctx, false)
	if err != nil || len(runs) != 1 || !runs[0].Trigger.IsBot || runs[0].State != RunWaiting {
		t.Fatal(runs, err)
	}
}
