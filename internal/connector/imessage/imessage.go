// Package imessage imports plain text from a Mac Messages database read-only.
package imessage

import (
	"context"
	"database/sql"
	"net/url"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	"github.com/yintamaa/life-agent/internal/connector"
	"github.com/yintamaa/life-agent/internal/model"
	_ "modernc.org/sqlite"
)

type Config struct {
	Enabled  bool          `yaml:"enabled"`
	Path     string        `yaml:"path"`
	Interval time.Duration `yaml:"interval"`
}
type Reader struct{ cfg Config }

func New(cfg Config) *Reader {
	if cfg.Interval <= 0 {
		cfg.Interval = 15 * time.Second
	}
	if cfg.Path == "" {
		cfg.Path = "~/Library/Messages/chat.db"
	}
	return &Reader{cfg}
}
func (*Reader) ID() string       { return model.PlatformIMessage }
func (*Reader) Platform() string { return model.PlatformIMessage }
func (*Reader) Name() string     { return "iMessage" }
func (r *Reader) Run(ctx context.Context, sink connector.Sink, st *connector.Status) error {
	path := r.cfg.Path
	if strings.HasPrefix(path, "~/") {
		home, err := os.UserHomeDir()
		if err != nil {
			return err
		}
		path = filepath.Join(home, path[2:])
	}
	path, err := filepath.Abs(path)
	if err != nil {
		return err
	}
	uri := url.URL{Scheme: "file", Path: path, RawQuery: "mode=ro&_pragma=query_only(1)"}
	db, err := sql.Open("sqlite", uri.String())
	if err != nil {
		return err
	}
	defer db.Close()
	return connector.PollLoop(ctx, st, r.cfg.Interval, func(ctx context.Context) error { return r.sync(ctx, sink, db) })
}

func (r *Reader) sync(ctx context.Context, sink connector.Sink, db *sql.DB) error {
	cur, err := sink.Cursor(ctx, r.ID(), "rowid")
	if err != nil {
		return err
	}
	var after int64
	if cur != "" {
		after, err = strconv.ParseInt(cur, 10, 64)
		if err != nil {
			return err
		}
	} else {
		// Import a bounded history on first use, without flooding the inbox.
		if err := db.QueryRowContext(ctx, "SELECT max(0,coalesce(max(ROWID),0)-500) FROM message").Scan(&after); err != nil {
			return err
		}
	}
	rows, err := db.QueryContext(ctx, `
 SELECT m.ROWID, m.guid, m.date, m.is_from_me, m.is_read, coalesce(m.text,''), coalesce(h.id,''),
 c.guid, coalesce(nullif(c.display_name,''),c.chat_identifier,c.guid), c.style
 FROM message m
 JOIN chat_message_join j ON j.message_id=m.ROWID JOIN chat c ON c.ROWID=j.chat_id
 LEFT JOIN handle h ON h.ROWID=m.handle_id WHERE m.ROWID>? ORDER BY m.ROWID LIMIT 500`, after)
	if err != nil {
		return err
	}
	defer rows.Close()
	var batch []model.Message
	seen := map[string]bool{}
	for rows.Next() {
		var m model.Message
		var c model.Conversation
		var date, style int64
		if err := rows.Scan(&after, &m.ID, &date, &m.IsSelf, &m.AlreadyRead, &m.Text, &m.SenderID, &c.NativeID, &c.Title, &style); err != nil {
			return err
		}
		c.ID, c.Source, c.Platform, c.Kind = model.ConvID(r.ID(), c.NativeID), r.ID(), r.Platform(), model.KindP2P
		if style == 43 {
			c.Kind = model.KindGroup
		}
		if !seen[c.ID] {
			if err := sink.UpsertConversation(ctx, c); err != nil {
				return err
			}
			seen[c.ID] = true
		}
		m.ID, m.ConversationID, m.Source, m.SenderName, m.Type = model.ConvID(c.ID, m.ID), c.ID, r.ID(), m.SenderID, model.TypeText
		if m.Text == "" || m.Text == "\ufffc" {
			m.Text = "[富文本或附件]"
			m.Type = model.TypeOther
		}
		if date < 1e12 {
			date *= 1e9
		}
		m.SentAt = time.Unix(978307200, date)
		m.AlreadyRead = m.AlreadyRead || cur == ""
		batch = append(batch, m)
	}
	if err := rows.Err(); err != nil {
		return err
	}
	if err := sink.IngestMessages(ctx, batch); err != nil {
		return err
	}
	if cur != "" && len(batch) == 0 {
		return nil
	}
	return sink.SetCursor(ctx, r.ID(), "rowid", strconv.FormatInt(after, 10))
}
