package store

import (
	"context"
	"database/sql"
	"errors"
	"sort"
	"time"

	"github.com/yintamaa/life-agent/pkg/channel"
	"github.com/yintamaa/life-agent/pkg/priority"
)

const prioritySource = "extension:larkx:larkx"

const prioritySchema = `
CREATE TABLE IF NOT EXISTS priority_items (
 id TEXT PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE,
 evidence TEXT NOT NULL UNIQUE REFERENCES messages(id) ON DELETE CASCADE,
 conversation TEXT NOT NULL, subject_key TEXT NOT NULL, title TEXT NOT NULL,
 reason TEXT NOT NULL, due INTEGER NOT NULL, urgent INTEGER NOT NULL,
 state TEXT NOT NULL DEFAULT 'open', wake INTEGER NOT NULL DEFAULT 0,
 updated INTEGER NOT NULL, revision INTEGER NOT NULL DEFAULT 1
);
CREATE INDEX IF NOT EXISTS priority_match ON priority_items(conversation,subject_key,updated);
CREATE TABLE IF NOT EXISTS priority_candidates (
 id TEXT PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE, sent INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS priority_expiry ON priority_candidates(sent);
CREATE TABLE IF NOT EXISTS priority_context (
 request TEXT PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE,
 reply TEXT UNIQUE REFERENCES messages(id) ON DELETE CASCADE,
 advice TEXT NOT NULL DEFAULT ''
);
CREATE TABLE IF NOT EXISTS priority_handoffs (
 item_id TEXT NOT NULL, personal INTEGER NOT NULL, revision INTEGER NOT NULL,
 task_id TEXT NOT NULL, request_seq INTEGER NOT NULL, reply_seq INTEGER NOT NULL DEFAULT 0,
 PRIMARY KEY(item_id,personal)
);
`

type PriorityRow struct {
	priority.Item
	ID           string            `json:"id"`
	Conversation string            `json:"conversation"`
	Chat         string            `json:"chat"`
	Text         string            `json:"text"`
	Sender       string            `json:"sender"`
	Sent         int64             `json:"sent"`
	State        string            `json:"state"`
	Wake         int64             `json:"wake"`
	Revision     int64             `json:"revision"`
	Rank         int               `json:"rank"`
	Source       string            `json:"source,omitempty"`
	TodoID       string            `json:"todo_id,omitempty"`
	Automatic    bool              `json:"automatic,omitempty"`
	Personal     bool              `json:"personal,omitempty"`
	Acceptance   string            `json:"acceptance,omitempty"`
	Updated      int64             `json:"-"`
	Handoff      *priority.Receipt `json:"handoff,omitempty"`
}

func priorityChat(chat channel.Conversation) bool {
	if chat.Kind != channel.KindP2P && chat.Kind != channel.KindGroup {
		return false
	}
	switch chat.Platform {
	case channel.PlatformMail, channel.PlatformSMS, channel.PlatformNotification:
		return false
	}
	return chat.Source != "feishu"
}

func (s *Store) migratePriorityTodos() error {
	tx, err := s.db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	var hasDay, hasCapture bool
	if err := tx.QueryRow(`SELECT EXISTS(SELECT 1 FROM pragma_table_info('priority_items') WHERE name='due_day'),
 EXISTS(SELECT 1 FROM pragma_table_info('priority_candidates') WHERE name='can_capture')`).Scan(&hasDay, &hasCapture); err != nil {
		return err
	}
	if !hasDay {
		_, err = tx.Exec(`
ALTER TABLE priority_items ADD COLUMN due_day TEXT NOT NULL DEFAULT '';
ALTER TABLE priority_items ADD COLUMN automatic INTEGER NOT NULL DEFAULT 0;
ALTER TABLE priority_items ADD COLUMN title_edited INTEGER NOT NULL DEFAULT 0;
ALTER TABLE priority_items ADD COLUMN day_edited INTEGER NOT NULL DEFAULT 0;
CREATE INDEX priority_chat ON priority_items(conversation, state);`)
		if err != nil {
			return err
		}
	}
	if !hasCapture {
		if _, err := tx.Exec(`ALTER TABLE priority_candidates ADD COLUMN can_capture INTEGER NOT NULL DEFAULT 0`); err != nil {
			return err
		}
	}
	return tx.Commit()
}

func trackPriority(ctx context.Context, tx *sql.Tx, id string, suggestion priority.Suggestion, now time.Time, complete bool) error {
	quote := suggestion.Quote
	var signal priority.Signal
	var chat, sender string
	var sent int64
	err := tx.QueryRowContext(ctx, `SELECT m.conversation_id,m.sender_id,m.sent_at,substr(m.text,1,400),m.is_self,
 (m.mentions_me OR c.kind='p2p')
 FROM messages m JOIN conversations c ON c.id=m.conversation_id WHERE m.id=? AND m.source=? AND m.type='text'`, id, prioritySource).
		Scan(&chat, &sender, &sent, &signal.Text, &signal.Self, &signal.Directed)
	if errors.Is(err, sql.ErrNoRows) {
		return nil
	}
	if err != nil {
		return err
	}
	signal.At = time.UnixMilli(sent)
	if quote == "" {
		return recordPriority(ctx, tx, id, chat, sender, signal, "", now, false, false)
	}
	switch suggestion.Advice {
	case "", "decide", "prepare", "follow":
	default:
		return nil
	}
	if _, _, valid := priority.Extract(signal, quote); !valid {
		return nil
	}
	var allowed bool
	err = tx.QueryRowContext(ctx, `DELETE FROM priority_candidates WHERE id=? RETURNING can_capture`, id).Scan(&allowed)
	if errors.Is(err, sql.ErrNoRows) {
		return nil
	}
	if err != nil {
		return err
	}
	capture := allowed && complete && suggestion.Advice != ""
	if err := recordPriority(ctx, tx, id, chat, sender, signal, quote, now, false, capture); err != nil {
		return err
	}
	if complete && (suggestion.Advice == "decide" || suggestion.Advice == "prepare") {
		_, err = tx.ExecContext(ctx, `INSERT INTO priority_context(request,advice)
 SELECT evidence,? FROM priority_items WHERE evidence=? ON CONFLICT DO NOTHING`, suggestion.Advice, id)
	}
	return err
}

func ingestPriority(ctx context.Context, tx *sql.Tx, chat channel.Conversation, message channel.Message, candidate bool, now time.Time) error {
	private := chat.Kind == channel.KindP2P
	signal := priority.Signal{At: message.SentAt.Local(), Text: message.Text, Self: message.IsSelf, Directed: private || message.MentionsMe}
	if private && message.IsSelf && priority.IsAcceptance(message.Text) {
		return acceptOffer(ctx, tx, message, now)
	}
	if private && !message.IsSelf && priority.IsOffer(message.Text) {
		candidate = true
	}
	return recordPriority(ctx, tx, message.ID, chat.ID, message.SenderID, signal, "", now, candidate, true)
}

func acceptOffer(ctx context.Context, tx *sql.Tx, reply channel.Message, now time.Time) error {
	var id, sender string
	var sent int64
	signal := priority.Signal{Directed: true, Accepted: true}
	err := tx.QueryRowContext(ctx, `SELECT m.id,m.sender_id,m.sent_at,m.text FROM messages m
 JOIN priority_candidates eligible ON eligible.id=m.id
 WHERE m.id=(SELECT id FROM messages WHERE conversation_id=? AND id<>? ORDER BY sent_at DESC,rowid DESC LIMIT 1)
 AND m.source=? AND m.is_self=0 AND m.type='text' AND length(m.text)<=400 AND m.sent_at>=? AND m.sent_at<?`,
		reply.ConversationID, reply.ID, reply.Source, ms(reply.SentAt.Add(-10*time.Minute)), ms(reply.SentAt)).
		Scan(&id, &sender, &sent, &signal.Text)
	if errors.Is(err, sql.ErrNoRows) {
		return nil
	}
	if err != nil || !priority.IsOffer(signal.Text) {
		return err
	}
	signal.At = time.UnixMilli(sent)
	if err := recordPriority(ctx, tx, id, reply.ConversationID, sender, signal, "", now, false, true); err != nil {
		return err
	}
	if _, err := tx.ExecContext(ctx, `DELETE FROM priority_candidates WHERE id=?`, id); err != nil {
		return err
	}
	_, err = tx.ExecContext(ctx, `INSERT INTO priority_context(request,reply)
 SELECT evidence,? FROM priority_items WHERE evidence=? ON CONFLICT DO NOTHING`, reply.ID, id)
	return err
}

func recordPriority(ctx context.Context, tx *sql.Tx, id, chat, sender string, signal priority.Signal, quote string, now time.Time, candidate, capture bool) error {
	sent := ms(signal.At)
	if len(signal.Text) > 400 {
		if letters := []rune(signal.Text); len(letters) > 400 {
			capture = false
			candidate = false
			signal.Text = string(letters[:400])
		}
	}
	if target := priority.CancellationKey(signal); target != "" && sender != "" && quote == "" && !signal.Self {
		var previous string
		err := tx.QueryRowContext(ctx, `UPDATE priority_items SET state=CASE
 WHEN EXISTS(SELECT 1 FROM priority_handoffs WHERE personal=0 AND item_id=priority_items.id)
 OR (NOT automatic AND EXISTS(SELECT 1 FROM personal_todos WHERE id='message:'||priority_items.id))
 OR (automatic AND (title_edited OR day_edited OR EXISTS(SELECT 1 FROM personal_links WHERE todo_id='message:'||priority_items.id))) THEN 'open'
 ELSE 'done' END,reason='对方已撤销',urgent=0,evidence=?,updated=?,revision=revision+1
 WHERE id=(SELECT p.id FROM priority_items p JOIN messages m ON m.id=p.evidence WHERE p.conversation=? AND p.subject_key=?
 AND m.sender_id=? AND m.is_self=0 AND m.sent_at BETWEEN ? AND ? AND p.state NOT IN ('done','ignored') ORDER BY m.sent_at DESC LIMIT 1)
 RETURNING id`, id, ms(now), chat, target, sender, sent-86400000, sent).Scan(&previous)
		if errors.Is(err, sql.ErrNoRows) {
			return nil
		}
		if err != nil {
			return err
		}
		return syncAutomatic(ctx, tx, previous)
	}
	item, key, ok := priority.Extract(signal, quote)
	if !ok {
		if candidate {
			_, err := tx.ExecContext(ctx, `DELETE FROM priority_candidates WHERE sent<?`, ms(now.Add(-24*time.Hour)))
			if err != nil {
				return err
			}
			_, err = tx.ExecContext(ctx, `INSERT INTO priority_candidates(id,sent,can_capture)
 SELECT ?,?,NOT EXISTS(SELECT 1 FROM cursors WHERE source='inbox' AND key='auto_todo' AND value='off')`, id, sent)
			return err
		}
		return nil
	}
	if key != "" && (sender != "" || signal.Self) {
		var previous, state string
		var previousAt int64
		err := tx.QueryRowContext(ctx, `SELECT p.id,m.sent_at,p.state FROM priority_items p JOIN messages m ON m.id=p.evidence
 WHERE p.conversation=? AND p.subject_key=? AND m.sender_id=? AND m.is_self=? AND p.state!='done'
 AND m.sent_at>=? ORDER BY m.sent_at DESC LIMIT 1`, chat, key, sender, signal.Self, sent-86400000).Scan(&previous, &previousAt, &state)
		if err != nil && !errors.Is(err, sql.ErrNoRows) {
			return err
		}
		if previous != "" && previous != id {
			if previousAt >= sent || state == "ignored" {
				return nil
			}
			_, err = tx.ExecContext(ctx, `UPDATE priority_items SET evidence=?,title=CASE WHEN title_edited THEN title ELSE ? END,reason=?,
 due=CASE WHEN day_edited OR ?='' THEN due ELSE ? END,due_day=CASE WHEN day_edited OR ?='' THEN due_day ELSE ? END,
 urgent=?,updated=?,revision=revision+1 WHERE id=? AND NOT EXISTS (SELECT 1 FROM priority_items WHERE id=? OR evidence=?)`,
				id, item.Title, item.Reason, item.Day, item.Due, item.Day, item.Day, item.Urgent, ms(now), previous, id, id)
			if err != nil {
				return err
			}
			return syncAutomatic(ctx, tx, previous)
		}
	}
	result, err := tx.ExecContext(ctx, `INSERT INTO priority_items(id,evidence,conversation,subject_key,title,reason,due,urgent,updated,due_day)
 SELECT ?,?,?,?,?,?,?,?,?,? WHERE NOT EXISTS(SELECT 1 FROM priority_items WHERE evidence=?)
 ON CONFLICT(id) DO NOTHING`, id, id, chat, key, item.Title, item.Reason, item.Due, item.Urgent, ms(now), item.Day, id)
	if err != nil || !capture || !signal.CanCapture(quote) {
		return err
	}
	if count, err := result.RowsAffected(); err != nil || count == 0 {
		return err
	}
	result, err = tx.ExecContext(ctx, `INSERT INTO personal_todos(id,title,due,done,conversation,source)
 SELECT 'message:'||p.id,p.title,p.due_day,0,p.conversation,substr(c.title,1,300)
 FROM priority_items p JOIN inbox_conversations c ON c.id=p.conversation WHERE p.id=? AND NOT `+isAlert+`
 AND NOT EXISTS(SELECT 1 FROM cursors WHERE source='inbox' AND key='auto_todo' AND value='off')
 ON CONFLICT(id) DO NOTHING`, id)
	if err != nil {
		return err
	}
	if count, err := result.RowsAffected(); err != nil || count == 0 {
		return err
	}
	_, err = tx.ExecContext(ctx, `UPDATE priority_items SET automatic=1 WHERE id=?`, id)
	return err
}

func syncAutomatic(ctx context.Context, tx *sql.Tx, id string) error {
	_, err := tx.ExecContext(ctx, `UPDATE personal_todos AS t SET title=p.title,due=p.due_day,
 done=p.state IN ('done','ignored'),revision=t.revision+1 FROM priority_items p
 WHERE p.id=? AND p.automatic AND t.id='message:'||p.id AND t.conversation=p.conversation`, id)
	return err
}

func (s *Store) seedPriorities() error {
	ctx := context.Background()
	tx, err := s.db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	result, err := tx.Exec(`INSERT OR IGNORE INTO cursors(source,key,value) VALUES('inbox','priority_seed_v2','1')`)
	if err != nil {
		return err
	}
	if count, _ := result.RowsAffected(); count == 0 {
		return nil
	}
	now := time.Now()
	cutoff := ms(now.Add(-24 * time.Hour))
	rows, err := tx.Query(`SELECT m.id FROM inbox_conversations c CROSS JOIN messages m ON m.conversation_id=c.id
 WHERE c.source=? AND c.last_message_at>=? AND m.sent_at BETWEEN ? AND ? AND m.type='text' AND c.triage_mode!='mute'
 AND (m.is_self=1 OR (c.needs_attention=1 AND c.triage_start>0 AND m.sent_at>=c.triage_start))
 AND NOT `+isAlert+` ORDER BY m.sent_at DESC LIMIT 200`, prioritySource, cutoff, cutoff, ms(now))
	if err != nil {
		return err
	}
	var ids []string
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			rows.Close()
			return err
		}
		ids = append(ids, id)
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return err
	}
	for index := len(ids) - 1; index >= 0; index-- {
		if err := trackPriority(ctx, tx, ids[index], priority.Suggestion{}, now, false); err != nil {
			return err
		}
	}
	return tx.Commit()
}

func (s *Store) Priorities(ctx context.Context, now time.Time) ([]PriorityRow, error) {
	return s.priorities(ctx, now, false)
}

func (s *Store) Today(ctx context.Context, now time.Time) ([]PriorityRow, error) {
	return s.priorities(ctx, now, true)
}

func (s *Store) priorities(ctx context.Context, now time.Time, today bool) ([]PriorityRow, error) {
	query := `SELECT p.id,p.conversation,c.title,coalesce(t.title,p.title),p.reason,
 CASE WHEN t.id IS NULL OR t.due=p.due_day THEN p.due ELSE 0 END,p.urgent,
 CASE WHEN t.done=1 AND p.state!='ignored' THEN 'done' WHEN t.done=0 AND p.state IN ('done','ignored') THEN 'open' ELSE p.state END,p.wake,p.revision,
 m.text,CASE WHEN m.is_self THEN '我' ELSE m.sender_name END,m.sent_at,c.source,coalesce(t.due,p.due_day),p.automatic,coalesce(t.id,'') AS todo_id,0 AS personal,coalesce(reply.text,''),
 CASE WHEN p.title_edited THEN '' ELSE coalesce(extra.advice,'') END,p.updated AS last_update
 FROM priority_items p JOIN inbox_conversations c ON c.id=p.conversation JOIN messages m ON m.id=p.evidence
 LEFT JOIN priority_context extra ON extra.request=m.id LEFT JOIN messages reply ON reply.id=extra.reply
 LEFT JOIN personal_todos t ON t.id='message:'||p.id AND t.conversation=p.conversation
 WHERE NOT ` + isAlert + ` AND (t.done=0 OR (t.done IS NULL AND p.state NOT IN ('done','ignored')) OR p.updated>=?)`
	if today {
		query += ` UNION ALL
 SELECT t.id,t.conversation,t.source,t.title,'个人待办',0,0,'open',0,t.revision,
 '', '',0,'',t.due,0,t.id,1,'','',t.rowid
 FROM personal_todos t WHERE t.done=0 AND NOT EXISTS (SELECT 1 FROM priority_items p
 JOIN inbox_conversations c ON c.id=p.conversation WHERE t.id LIKE 'message:%' AND p.id=substr(t.id,9)
 AND p.conversation=t.conversation AND NOT ` + isAlert + `)`
	}
	query = `SELECT items.*,` + receiptColumns + ` FROM (` + query + `) AS items
 LEFT JOIN priority_handoffs h ON h.item_id=items.id AND h.personal=items.personal
 LEFT JOIN tasks host ON host.id=h.task_id AND h.reply_seq=0
 ORDER BY last_update DESC,1`
	rows, err := s.db.QueryContext(ctx, query, ms(now.Add(-7*24*time.Hour)))
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	items := []PriorityRow{}
	for rows.Next() {
		var item PriorityRow
		var hint string
		var receipt priority.Receipt
		if err := rows.Scan(&item.ID, &item.Conversation, &item.Chat, &item.Title, &item.Reason, &item.Due, &item.Urgent, &item.State, &item.Wake, &item.Revision, &item.Text, &item.Sender, &item.Sent, &item.Source, &item.Day, &item.Automatic, &item.TodoID, &item.Personal, &item.Acceptance, &hint, &item.Updated,
			&receipt.Task, &receipt.Request, &receipt.Reply, &receipt.Revision, &receipt.State); err != nil {
			return nil, err
		}
		if receipt.Task != "" {
			item.Handoff = &receipt
		}
		if item.Day == "" && item.Due > 0 {
			item.Day = time.UnixMilli(item.Due).In(now.Location()).Format(time.DateOnly)
		}
		if item.State == "later" && item.Wake <= ms(now) {
			item.State = "open"
		}
		item.Rank = item.Item.Rank(now)
		if item.State == "open" && item.Reason != "对方已撤销" {
			item.Advice = priority.Advice(item.Title, hint)
		}
		items = append(items, item)
	}
	sort.SliceStable(items, func(left, right int) bool {
		first, second := items[left], items[right]
		if first.Rank != second.Rank {
			return first.Rank < second.Rank
		}
		if first.Day != second.Day {
			return first.Day != "" && (second.Day == "" || first.Day < second.Day)
		}
		return first.Due > 0 && (second.Due == 0 || first.Due < second.Due)
	})
	return items, rows.Err()
}

func (s *Store) SetPriority(ctx context.Context, id, state string, revision int64, now time.Time) error {
	var wake int64
	switch state {
	case "open", "done", "waiting", "ignored":
	case "later":
		wake = ms(now.Add(time.Hour))
	default:
		return errors.New("invalid state")
	}
	s.wmu.Lock()
	defer s.wmu.Unlock()
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	var source string
	err = tx.QueryRowContext(ctx, `UPDATE priority_items SET state=?,wake=?,revision=revision+1,updated=? WHERE id=? AND revision=?
 RETURNING (SELECT source FROM messages WHERE messages.id=priority_items.id)`, state, wake, ms(now), id, revision).Scan(&source)
	if err != nil {
		return err
	}
	_, err = tx.ExecContext(ctx, `UPDATE personal_todos SET done=?,revision=revision+1
 WHERE id='message:'||? AND conversation=(SELECT conversation FROM priority_items WHERE id=?)`, state == "done" || state == "ignored", id, id)
	if err != nil {
		return err
	}
	if err := tx.Commit(); err != nil {
		return err
	}
	s.changed(source)
	return nil
}
