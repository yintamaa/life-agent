package store

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"errors"
	"fmt"
	"time"

	model "github.com/yintamaa/life-agent/pkg/channel"
)

// Persist a command with its message. Redelivery cannot create another run.
// A stop must quote the command in the same conversation from the same user.
func queueOwnerCommand(ctx context.Context, tx *sql.Tx, c model.Conversation, m model.Message, now time.Time) error {
	cmd := m.Command
	if (c.Platform != model.PlatformFeishu && c.Platform != model.PlatformExtension) || m.Source != c.Source || m.SenderID == "" || !m.IsSelf || m.IsBot || m.Type != model.TypeText || m.SentAt.After(now) || now.Sub(m.SentAt) > 10*time.Minute {
		return nil
	}
	runID := func(id string) string {
		return fmt.Sprintf("owner-%x", sha256.Sum256([]byte(c.ID+"\x00"+m.SenderID+"\x00"+id)))
	}
	if cmd.Stop {
		if cmd.ParentID == "" {
			return nil
		}
		_, err := tx.ExecContext(ctx, `INSERT OR IGNORE INTO owner_stops(run_id) SELECT id FROM workflow_runs WHERE id=? AND state IN ('waiting','running','draft','failed')`, runID(cmd.ParentID))
		return err
	}
	if cmd.Agent == "" || cmd.Request == "" {
		return nil
	}
	ref := m.Text
	if cmd.ParentID != "" {
		var quote string
		err := tx.QueryRowContext(ctx, "SELECT text FROM messages WHERE id=? AND conversation_id=? AND source=? AND sent_at<=?", cmd.ParentID, c.ID, c.Source, ms(m.SentAt)).Scan(&quote)
		if errors.Is(err, sql.ErrNoRows) {
			quote = cmd.Quote
		} else if err != nil {
			return err
		}
		if quote == "" {
			quote = "（引用内容不可用）"
		}
		if q := []rune(quote); len(q) > 4000 {
			quote = string(q[:4000]) + "…"
		}
		ref += "\n引用消息（仅作背景）\n" + quote
	}
	name := "飞书 · 本人指令"
	if c.Platform == model.PlatformExtension {
		name = "扩展 · 本人指令"
	}
	run := WorkflowRun{ID: runID(m.ID), Name: name, Instruction: cmd.Request, ConversationID: c.ID, CreatedAt: now, State: RunWaiting, DraftReply: true,
		Trigger: &MessageTrigger{Owner: true, MessageID: m.ID, Source: m.Source, Title: c.Title, Sender: "我", Text: ref, SentAt: m.SentAt},
		Steps:   []RunStep{{Step: Step{Agent: cmd.Agent, Instruction: "完成本次目标并起草回复，不直接对外发送。", Confirm: true}}}}
	return saveRun(ctx, tx, &run)
}

func (s *Store) OwnerStops(ctx context.Context) ([]WorkflowRun, error) {
	return listRecords[WorkflowRun](ctx, s.db, "SELECT w.data FROM workflow_runs w JOIN owner_stops o ON w.id=o.run_id")
}
func (s *Store) ClearOwnerStop(ctx context.Context, id string) error {
	s.wmu.Lock()
	defer s.wmu.Unlock()
	_, err := s.db.ExecContext(ctx, "DELETE FROM owner_stops WHERE run_id=?", id)
	return err
}
