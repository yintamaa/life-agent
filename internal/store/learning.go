package store

import (
	"context"
	"crypto/rand"
	"database/sql"
	"encoding/json"
	"errors"
	"strings"
	"time"

	"github.com/yintamaa/life-agent/pkg/memory"
)

// Keep knowledge's eight-column layout for in-place upgrades and rollbacks.
// User edits keep the original workspace boundary, never change it implicitly.
const learningSchema = styleSchema + `
CREATE TABLE IF NOT EXISTS memory_rules(
 item TEXT PRIMARY KEY REFERENCES knowledge(id) ON DELETE CASCADE,
 binding TEXT NOT NULL, slot TEXT NOT NULL, task TEXT NOT NULL,
 previous TEXT NOT NULL, previous_rev INTEGER NOT NULL,
 automatic INTEGER NOT NULL DEFAULT 1);
CREATE INDEX IF NOT EXISTS memory_slot ON memory_rules(binding,slot);
`

type MemoryReceipt struct {
	Action       string `json:"action"`
	ReplacedID   string `json:"replaced_id,omitempty"`
	ID           string `json:"id,omitempty"`
	Updated      int64  `json:"updated,omitempty"`
	Project      string `json:"project,omitempty"`
	Shared       bool   `json:"shared,omitempty"`
	WithQuestion bool   `json:"with_question,omitempty"`
}

func (s *Store) Learning(ctx context.Context) (bool, error) {
	flag, err := s.Cursor(ctx, "knowledge", "learning")
	return err == nil && flag != "no", err
}

// Begin a fresh review window on either edge. Re-enabling must never sweep
// conversations from the paused period into a later digest.
func (s *Store) SetLearning(ctx context.Context, on bool) error {
	s.wmu.Lock()
	defer s.wmu.Unlock()
	value := "no"
	if on {
		value = "yes"
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if _, err = tx.ExecContext(ctx, "DELETE FROM memory_styles"); err != nil {
		return err
	}
	_, err = tx.ExecContext(ctx, `INSERT INTO cursors(source,key,value) VALUES ('knowledge','learning',?),('knowledge','learning_since',?)
 ON CONFLICT(source,key) DO UPDATE SET value=excluded.value`, value, time.Now().UnixMilli())
	if err != nil {
		return err
	}
	if err = tx.Commit(); err == nil {
		s.changed("knowledge")
	}
	return err
}

func learningWindow(ctx context.Context, db recordReader) (on bool, since int64, err error) {
	err = db.QueryRowContext(ctx, `SELECT coalesce((SELECT value FROM cursors WHERE source='knowledge' AND key='learning'),'yes')<>'no',
 coalesce((SELECT CAST(value AS INTEGER) FROM cursors WHERE source='knowledge' AND key='learning_since'),0)`).Scan(&on, &since)
	return
}

var staleMemory = errors.New("记忆已变化，请刷新后查看当前版本")

type ruleRevision struct {
	id, slot, body string
	rev            int64
}

func findRule(ctx context.Context, tx *sql.Tx, c memory.Change) (ruleRevision, error) {
	// A short forget request is applied only if it identifies one item.
	// It can never archive every memory or a hand-written entry.
	filter := "r.slot=?"
	args := []any{c.Binding, c.Item.Project, c.Slot}
	if c.Forget {
		filter = "r.automatic=1 AND (r.slot=? OR instr(lower(k.body),lower(?))>0)"
		args = append(args, c.Item.Body)
	}
	rows, err := tx.QueryContext(ctx, `SELECT k.id,r.slot,k.body,k.updated FROM memory_rules r JOIN knowledge k ON k.id=r.item
 WHERE r.binding=? AND k.project=? AND k.state='active' AND `+filter+" LIMIT 2", args...)
	if err != nil {
		return ruleRevision{}, err
	}
	defer rows.Close()
	var old ruleRevision
	for rows.Next() {
		if old.id != "" {
			return ruleRevision{}, staleMemory
		}
		if err = rows.Scan(&old.id, &old.slot, &old.body, &old.rev); err != nil {
			return ruleRevision{}, err
		}
	}
	return old, rows.Err()
}

func setMemoryState(ctx context.Context, tx *sql.Tx, id string, rev int64, from, to string) (int64, error) {
	next := max(time.Now().UnixMilli(), rev+1)
	if to == "active" {
		var err error
		if next, err = activeRevision(ctx, tx, rev); err != nil {
			return 0, err
		}
	}
	r, err := tx.ExecContext(ctx, "UPDATE knowledge SET state=?,updated=? WHERE id=? AND updated=? AND state=?", to, next, id, rev, from)
	if err != nil {
		return 0, err
	}
	if n, _ := r.RowsAffected(); n != 1 {
		return 0, staleMemory
	}
	return next, nil
}

// Learn writes the replacement and archives its predecessor in one transaction.
// Retries of the same statement do not create a new record or change its date.
func (s *Store) Learn(ctx context.Context, task string, c memory.Change) (MemoryReceipt, error) {
	return s.learn(ctx, task, c, false)
}

func (s *Store) learn(ctx context.Context, task string, c memory.Change, inferred bool) (MemoryReceipt, error) {
	s.wmu.Lock()
	defer s.wmu.Unlock()
	var out MemoryReceipt
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return out, err
	}
	defer tx.Rollback()
	on, _, err := learningWindow(ctx, tx)
	if err != nil {
		return out, err
	}
	if !on && !c.Forget {
		if inferred || c.ExistingOnly {
			return out, nil
		}
		return MemoryReceipt{Action: "paused"}, nil
	}
	if inferred {
		enough, err := observeStyle(ctx, tx, task, c, time.Now())
		if err != nil {
			return out, err
		}
		if !enough {
			return out, tx.Commit()
		}
	}
	k := c.Item
	out.Project, out.Shared = k.Project, c.Binding != ""
	old, err := findRule(ctx, tx, c)
	if err != nil {
		if c.Forget && errors.Is(err, staleMemory) {
			out.Action = "ambiguous"
			return out, nil
		}
		return out, err
	}
	if inferred && old.id != "" {
		return out, nil
	}
	if c.ExistingOnly && old.id == "" {
		return MemoryReceipt{}, nil
	}
	if c.Forget && old.id == "" {
		out.Action = "missing"
		return out, nil
	}
	if !c.Forget {
		if c.Slot == "" || task == "" || c.Binding != "" && k.Project == "" || k.Normalize() != nil {
			return MemoryReceipt{}, errors.New("无效的自动记忆")
		}
		if k.Kind == "经验" {
			// A repeated lesson must respect an earlier dismissal or deletion.
			var seen bool
			if err = tx.QueryRowContext(ctx, "SELECT EXISTS(SELECT 1 FROM memory_seen WHERE fingerprint=?)", c.Binding+k.Fingerprint()).Scan(&seen); err != nil || seen {
				return MemoryReceipt{}, err
			}
		}
		if old.id != "" && old.body == k.Body {
			out.Action = "unchanged"
			out.ID, out.Updated = old.id, old.rev
			return out, nil
		}
	}
	if old.id != "" {
		out.ReplacedID = old.id
		old.rev, err = setMemoryState(ctx, tx, old.id, old.rev, "active", "archive")
		if err != nil {
			return MemoryReceipt{}, err
		}
	}
	if c.Forget {
		out.Action, out.ID, out.Updated = "forgotten", old.id, old.rev
	} else {
		k.ID = rand.Text()
		if k.Updated, err = activeRevision(ctx, tx, old.rev); err != nil {
			return MemoryReceipt{}, err
		}
		k.Source = "自动记忆 · " + task
		if inferred {
			k.Source = "三个话题的相同偏好 · " + task
		}
		if (k.Project == "" || c.Binding != "") && k.Kind == "偏好" && memory.IsStyleSlot(c.Slot) {
			key := styleKey(c.Binding, c.Slot)
			if _, err = tx.ExecContext(ctx, "INSERT OR IGNORE INTO memory_seen VALUES(?)", "style/"+key); err != nil {
				return MemoryReceipt{}, err
			}
			if _, err = tx.ExecContext(ctx, "DELETE FROM memory_styles WHERE slot=?", key); err != nil {
				return MemoryReceipt{}, err
			}
		}
		if k.Kind == "经验" {
			k.Source = "独立复核通过 · " + task
		}
		_, err = tx.ExecContext(ctx, "INSERT INTO knowledge VALUES(?,?,?,?,?,?,'active',?)", k.ID, k.Title, k.Body, k.Kind, k.Project, k.Source, k.Updated)
		if err != nil {
			return MemoryReceipt{}, err
		}
		_, err = tx.ExecContext(ctx, `INSERT INTO memory_rules(item,binding,slot,task,previous,previous_rev) VALUES (?,?,?,?,?,?)`, k.ID, c.Binding, c.Slot, task, old.id, old.rev)
		if err != nil {
			return MemoryReceipt{}, err
		}
		_, err = tx.ExecContext(ctx, "INSERT OR IGNORE INTO memory_seen VALUES(?)", c.Binding+k.Fingerprint())
		if err != nil {
			return MemoryReceipt{}, err
		}
		out.Action, out.ID, out.Updated = "saved", k.ID, k.Updated
		if inferred {
			out.Action = "inferred"
		}
		if old.id != "" {
			out.Action = "replaced"
		}
	}
	if err = tx.Commit(); err != nil {
		return MemoryReceipt{}, err
	}
	s.changed("knowledge")
	return out, nil
}

// UndoMemory uses the exact version seen by the user. Never resurrect a
// predecessor that was subsequently edited, deleted or superseded.
func (s *Store) UndoMemory(ctx context.Context, id string, rev int64) error {
	s.wmu.Lock()
	defer s.wmu.Unlock()
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	var previous string
	var previousRev int64
	err = tx.QueryRowContext(ctx, `SELECT r.previous,r.previous_rev FROM memory_rules r JOIN knowledge k ON k.id=r.item
 WHERE k.id=? AND k.updated=? AND k.state='active' AND r.automatic=1`, id, rev).Scan(&previous, &previousRev)
	if errors.Is(err, sql.ErrNoRows) {
		return staleMemory
	}
	if err != nil {
		return err
	}
	if _, err = setMemoryState(ctx, tx, id, rev, "active", "archive"); err != nil {
		return err
	}
	if previous != "" {
		if _, err = setMemoryState(ctx, tx, previous, previousRev, "archive", "active"); err != nil {
			return err
		}
	}
	if err = tx.Commit(); err == nil {
		s.changed("knowledge")
	}
	return err
}

func saveEditedMemory(ctx context.Context, tx *sql.Tx, k Knowledge, rev int64) error {
	var project, slot, binding, body, title, kind, source string
	err := tx.QueryRowContext(ctx, `SELECT k.project,r.slot,r.binding,k.body,k.title,k.kind,k.source FROM knowledge k JOIN memory_rules r ON r.item=k.id WHERE k.id=? AND k.updated=?`, k.ID, rev).Scan(&project, &slot, &binding, &body, &title, &kind, &source)
	if err == nil {
		if project != k.Project {
			return errors.New("自动记忆不能跨项目移动，请另存后归档原条目")
		}
		if k.State == "active" {
			// Restoring an archived version explicitly replaces the current one.
			_, err = tx.ExecContext(ctx, `UPDATE knowledge SET state='archive',updated=max(updated+1,?) WHERE project=? AND id<>? AND state='active' AND id IN
 (SELECT item FROM memory_rules WHERE binding=? AND slot=?)`, k.Updated, project, k.ID, binding, slot)
			if err != nil {
				return err
			}
		}
		if body != k.Body || title != k.Title || source != k.Source || kind != k.Kind || k.State == "active" {
			if _, err = tx.ExecContext(ctx, "UPDATE memory_rules SET automatic=0,previous='',previous_rev=0 WHERE item=?", k.ID); err != nil {
				return err
			}
		}
	} else if !errors.Is(err, sql.ErrNoRows) {
		return err
	}
	res, err := tx.ExecContext(ctx, "UPDATE knowledge SET title=?,body=?,kind=?,project=?,source=?,state=?,updated=? WHERE id=? AND updated=? AND state<>'linked'", k.Title, k.Body, k.Kind, k.Project, k.Source, k.State, k.Updated, k.ID, rev)
	if err != nil {
		return err
	}
	if n, _ := res.RowsAffected(); n != 1 {
		return staleMemory
	}
	return nil
}

// Only plain, non-scoped material is eligible for the optional global digest.
func digestible(text string) bool {
	return memory.EligibleSource(text) && !strings.Contains(text, "#")
}

// LabelMemoryEvents resolves titles at display time. History only holds IDs and
// revisions; deleting or editing a memory cannot expose its old title here.
func (s *Store) LabelMemoryEvents(ctx context.Context, events []TaskEvent) error {
	ids := map[string]bool{}
	type payload struct {
		Included []memory.Reference `json:"included"`
		Memory   *MemoryReceipt     `json:"memory"`
	}
	found := map[int]payload{}
	for i, e := range events {
		if e.Type != "memory_context" && e.Type != "user" && e.Type != "assistant_actions" {
			continue
		}
		var p payload
		if json.Unmarshal(e.Payload, &p) != nil {
			continue
		}
		if p.Memory != nil && p.Memory.ID != "" {
			ids[p.Memory.ID] = true
		} else if len(p.Included) == 0 {
			continue
		}
		for _, ref := range p.Included {
			ids[ref.ID] = true
		}
		found[i] = p
	}
	if len(ids) == 0 {
		return nil
	}
	keys, err := json.Marshal(ids)
	if err != nil {
		return err
	}
	rows, err := s.db.QueryContext(ctx, `SELECT id,title,updated,state FROM knowledge WHERE id IN (SELECT key FROM json_each(?))`, string(keys))
	if err != nil {
		return err
	}
	defer rows.Close()
	titles := map[string]Knowledge{}
	for rows.Next() {
		var k Knowledge
		if err = rows.Scan(&k.ID, &k.Title, &k.Updated, &k.State); err != nil {
			return err
		}
		titles[k.ID] = k
	}
	if err = rows.Err(); err != nil {
		return err
	}
	type label struct {
		memory.Reference
		Title  string `json:"title,omitempty"`
		Linked bool   `json:"linked,omitempty"`
	}
	for i, p := range found {
		if len(p.Included) > 0 && events[i].Type == "memory_context" {
			labels := make([]label, 0, len(p.Included))
			for _, ref := range p.Included {
				entry := label{Reference: ref}
				if k, ok := titles[ref.ID]; ok && k.Updated == ref.Updated && (k.State == "active" || k.State == "linked") {
					entry.Title = k.Title
					entry.Linked = k.State == "linked"
				}
				labels = append(labels, entry)
			}
			events[i].Payload, _ = json.Marshal(map[string]any{"included": labels})
		} else if p.Memory != nil {
			k := titles[p.Memory.ID]
			if k.Updated == p.Memory.Updated && (k.State == "active" || k.State == "archive" && p.Memory.Action == "forgotten") {
				continue
			}
			var fields map[string]json.RawMessage
			if json.Unmarshal(events[i].Payload, &fields) != nil {
				continue
			}
			fields["memory_changed"] = json.RawMessage("true")
			events[i].Payload, _ = json.Marshal(fields)
		}
	}
	return nil
}

// RestoreMemory only reactivates the selected automatic version if the slot
// is vacant. An old tab or old "forget" receipt must never displace a newer rule.
func (s *Store) RestoreMemory(ctx context.Context, id string, rev int64) error {
	s.wmu.Lock()
	defer s.wmu.Unlock()
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	var busy bool
	err = tx.QueryRowContext(ctx, `SELECT EXISTS(
 SELECT 1 FROM memory_rules other JOIN knowledge active ON active.id=other.item
 WHERE other.binding=r.binding AND other.slot=r.slot AND active.project=k.project AND active.state='active')
 FROM memory_rules r JOIN knowledge k ON r.item=k.id
 WHERE k.id=? AND k.updated=? AND k.state='archive' AND r.automatic=1`, id, rev).Scan(&busy)
	if errors.Is(err, sql.ErrNoRows) {
		return staleMemory
	}
	if err != nil {
		return err
	}
	if busy {
		return errors.New("已有其他版本生效，未覆盖。请先在「生效中」查看并归档当前版本")
	}
	if _, err = setMemoryState(ctx, tx, id, rev, "archive", "active"); err != nil {
		return err
	}
	// Undoing a restoration returns to an empty slot.
	if _, err = tx.ExecContext(ctx, "UPDATE memory_rules SET previous='',previous_rev=0 WHERE item=?", id); err != nil {
		return err
	}
	if err = tx.Commit(); err == nil {
		s.changed("knowledge")
	}
	return err
}
