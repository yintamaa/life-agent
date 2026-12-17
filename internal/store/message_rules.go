package store

import (
	"context"
	"crypto/rand"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"
	"unicode/utf8"

	model "github.com/yintamaa/life-agent/pkg/channel"
)

type MessageRuleSpec struct {
	IncludeBots     bool   `json:"include_bots"`
	ConversationID  string `json:"conversation_id"`
	TemplateID      string `json:"template_id"`
	Keyword         string `json:"keyword"`
	MentionOnly     bool   `json:"mention_only"`
	CooldownMinutes int    `json:"cooldown_minutes"`
}

type MessageRule struct {
	Paused          bool       `json:"paused"`
	Triggered       int        `json:"triggered"`
	Cooled          int        `json:"cooled"`
	Overflow        int        `json:"overflow"`
	LastTriggeredAt *time.Time `json:"last_triggered_at,omitempty"`
	Title           string     `json:"title"`
	Source          string     `json:"source"`
	MessageRuleSpec
	ID string `json:"id"`
}

type MessageTrigger struct {
	Owner     bool      `json:"owner,omitempty"`
	IsBot     bool      `json:"is_bot,omitempty"`
	RuleID    string    `json:"rule_id"`
	MessageID string    `json:"message_id"`
	Source    string    `json:"source"`
	Title     string    `json:"title"`
	Sender    string    `json:"sender"`
	Text      string    `json:"text"`
	SentAt    time.Time `json:"sent_at"`
}

func (s *Store) MessageRules(ctx context.Context) ([]MessageRule, error) {
	return listRecords[MessageRule](ctx, s.db, "SELECT data FROM message_rules ORDER BY rowid")
}

func (s *Store) AddMessageRule(ctx context.Context, spec MessageRuleSpec) (MessageRule, error) {
	spec.Keyword = strings.TrimSpace(spec.Keyword)
	rule := MessageRule{MessageRuleSpec: spec, ID: rand.Text()}
	if spec.Keyword == "" && !spec.MentionOnly || utf8.RuneCountInString(spec.Keyword) > 128 {
		return rule, errors.New("请指定关键词（最多 128 字）或仅在提及我时触发")
	}
	if spec.IncludeBots && spec.Keyword == "" {
		return rule, errors.New("包含机器人或手机通知时请指定关键词")
	}
	if spec.CooldownMinutes < 0 || spec.CooldownMinutes > 1440 {
		return rule, errors.New("冷却时间应在 0 到 1440 分钟之间")
	}
	s.wmu.Lock()
	defer s.wmu.Unlock()
	conv, err := s.GetConversation(ctx, spec.ConversationID)
	if err != nil {
		return rule, err
	}
	if conv.Platform == model.PlatformNotification && !spec.IncludeBots {
		return rule, errors.New("手机通知按自动消息处理，请明确勾选包含通知并填写关键词")
	}
	rule.Title, rule.Source = conv.Title, conv.Source
	t, err := s.Template(ctx, spec.TemplateID)
	if err != nil {
		return rule, err
	}
	if t.Kind != Workflow {
		return rule, errors.New("规则只能关联工作流")
	}
	data, err := json.Marshal(rule)
	if err != nil {
		return rule, err
	}
	res, err := s.db.ExecContext(ctx, `INSERT INTO message_rules(id,conversation_id,template_id,data,armed_at)
 VALUES(?,?,?,?,?) ON CONFLICT(conversation_id,template_id) DO NOTHING`, rule.ID, spec.ConversationID, spec.TemplateID, string(data), time.Now().UnixNano())
	if err != nil {
		return rule, err
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return rule, errors.New("本会话已关联此工作流")
	}
	s.changed("templates")
	return rule, nil
}

// Re-arm at the instant of resume so messages from the paused period
// cannot enter the review queue on a later connector sync.
func (s *Store) SetRulePaused(ctx context.Context, id string, paused bool) (MessageRule, error) {
	s.wmu.Lock()
	defer s.wmu.Unlock()
	rule, err := readRecord[MessageRule](s.db.QueryRowContext(ctx, "SELECT data FROM message_rules WHERE id=?", id))
	if err != nil || rule.Paused == paused {
		return rule, err
	}
	rule.Paused = paused
	data, err := json.Marshal(rule)
	if err != nil {
		return rule, err
	}
	_, err = s.db.ExecContext(ctx, "UPDATE message_rules SET data=?,armed_at=? WHERE id=?", string(data), time.Now().UnixNano(), id)
	if err == nil {
		s.changed("templates")
	}
	return rule, err
}

func (s *Store) DeleteMessageRule(ctx context.Context, id string) error {
	s.wmu.Lock()
	defer s.wmu.Unlock()
	res, err := s.db.ExecContext(ctx, "DELETE FROM message_rules WHERE id=?", id)
	if err != nil {
		return err
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return sql.ErrNoRows
	}
	s.changed("templates")
	return nil
}

func (s *Store) SnapshotSteps(ctx context.Context, steps []Step) ([]RunStep, error) {
	return snapshotSteps(ctx, s.db, steps)
}

func snapshotSteps(ctx context.Context, db recordReader, steps []Step) ([]RunStep, error) {
	out := make([]RunStep, len(steps))
	for i, step := range steps {
		out[i].Step = step
		if step.TeamID != "" {
			team, err := readRecord[Template](db.QueryRowContext(ctx, "SELECT data FROM templates WHERE id=? AND kind='team'", step.TeamID))
			if errors.Is(err, sql.ErrNoRows) {
				return nil, fmt.Errorf("第 %d 步的团队不存在", i+1)
			}
			if err != nil {
				return nil, err
			}
			out[i].Roster = &team
		}
	}
	return out, nil
}

// Called only for a newly inserted incoming message. Committing the pending
// run and message together gives replay protection across hub restarts.
// No incoming payload can approve a step or launch a process.
func matchMessageRules(ctx context.Context, tx *sql.Tx, c model.Conversation, m model.Message, now time.Time) error {
	rules, err := listRecords[MessageRule](ctx, tx, "SELECT data FROM message_rules WHERE conversation_id=? AND armed_at<=?", c.ID, m.SentAt.UnixNano())
	if err != nil || len(rules) == 0 {
		return err
	}
	text := strings.TrimSpace(m.Subject + "\n" + m.Text)
	if text == "" {
		return nil
	}
	// Only match text the user will see at the review gate.
	if chars := []rune(text); len(chars) > 4000 {
		text = string(chars[:4000]) + "…"
	}
	lower := strings.ToLower(text)
	for _, rule := range rules {
		if rule.Paused || (m.IsBot && !rule.IncludeBots) || (rule.MentionOnly && !m.MentionsMe) {
			continue
		}
		if !strings.Contains(lower, strings.ToLower(rule.Keyword)) {
			continue
		}
		fire, err := recordMatch(ctx, tx, rule, now)
		if err != nil {
			return err
		}
		if !fire {
			continue
		}
		t, err := readRecord[Template](tx.QueryRowContext(ctx, "SELECT data FROM templates WHERE id=?", rule.TemplateID))
		if err != nil {
			return err
		}
		steps, err := snapshotSteps(ctx, tx, t.Steps)
		if err != nil {
			return err
		}
		run := WorkflowRun{ID: rand.Text(), TemplateID: t.ID, Name: t.Name, Steps: steps, ConversationID: c.ID, State: RunWaiting, CreatedAt: now, DraftReply: t.DraftReply,
			Trigger: &MessageTrigger{IsBot: m.IsBot, RuleID: rule.ID, MessageID: m.ID, Title: c.Title, Source: c.Source, Sender: m.SenderName, Text: text, SentAt: m.SentAt}}
		if err := saveRun(ctx, tx, &run); err != nil {
			return err
		}
	}
	return nil
}

// A busy external conversation must not create an unbounded list of
// unreviewed runs, even if the user disables the cooldown. A skipped
// message stays in the inbox and the reason is counted on the rule.
const maxPendingPerRule = 50

func recordMatch(ctx context.Context, tx *sql.Tx, rule MessageRule, now time.Time) (bool, error) {
	fire := false
	if rule.LastTriggeredAt != nil && now.Before(rule.LastTriggeredAt.Add(time.Duration(rule.CooldownMinutes)*time.Minute)) {
		rule.Cooled++
	} else {
		var pending int
		if err := tx.QueryRowContext(ctx, `SELECT COUNT(*) FROM workflow_runs
    WHERE state='waiting' AND json_extract(data,'$.trigger.rule_id')=?`, rule.ID).Scan(&pending); err != nil {
			return false, err
		}
		if pending >= maxPendingPerRule {
			rule.Overflow++
		} else {
			rule.Triggered++
			rule.LastTriggeredAt = &now
			fire = true
		}
	}
	data, err := json.Marshal(rule)
	if err != nil {
		return false, err
	}
	_, err = tx.ExecContext(ctx, "UPDATE message_rules SET data=? WHERE id=?", string(data), rule.ID)
	return fire, err
}
