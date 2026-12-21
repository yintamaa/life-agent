package extension

import (
	"context"
	"encoding/base64"
	"errors"
	"fmt"
	"log/slog"
	"path/filepath"
	"slices"
	"strings"
	"sync/atomic"
	"time"

	connector "github.com/yintamaa/life-agent/pkg/channel"
)

// LarkxSource keeps the extension archive distinct from the legacy Feishu source.
const LarkxSource = "extension:larkx:larkx"

// Archive syncs a connector's archive and optionally delivers user-confirmed text.
type Archive struct {
	started time.Time
	login   loginFlow
	process atomic.Pointer[process]
	status  atomic.Pointer[ConnectorStatus]
	pkg     *Package
	Enabled bool
	data    string
	live    atomic.Pointer[process]
}

func Load(configs []Config, base, data string) ([]*Archive, error) {
	var result []*Archive
	ids := map[string]bool{}
	for _, cfg := range configs {
		if !cfg.Enabled && !cfg.Managed {
			continue
		}
		if cfg.Dir == "" {
			return nil, errors.New("扩展目录不能为空")
		}
		if !filepath.IsAbs(cfg.Dir) {
			cfg.Dir = filepath.Join(base, cfg.Dir)
		}
		p, err := Inspect(cfg)
		if err != nil {
			return nil, err
		}
		if ids[p.ID] {
			return nil, fmt.Errorf("重复的扩展 ID %q", p.ID)
		}
		ids[p.ID] = true
		if !slices.Contains(p.Supported, "archive") || !slices.Contains(p.Supported, "status") {
			return nil, fmt.Errorf("%s 未同时声明 status 和 archive，无法作为消息来源", p.ID)
		}
		a := &Archive{pkg: p, Enabled: cfg.Enabled, data: filepath.Join(data, "extensions", p.ID, p.Connector.ID)}
		if a.ID() == LarkxSource && p.session != nil {
			p.session.file, err = newSessionFile(data, p.dir, a.ID())
			if err != nil {
				return nil, errors.New("无法定位飞书登录数据目录")
			}
		}
		result = append(result, a)
	}
	return result, nil
}

func (a *Archive) CommandDefaults() connector.CommandConfig { return connector.CommandConfig{} }
func (a *Archive) Info() Report                             { return a.pkg.Report }

func (a *Archive) ID() string { return "extension:" + a.pkg.ID + ":" + a.pkg.Connector.ID }
func (a *Archive) Platform() string {
	if a.ID() == LarkxSource {
		return connector.PlatformFeishu
	}
	return connector.PlatformExtension
}
func (a *Archive) Name() string {
	if name := a.pkg.Connector.Name; name != "" {
		return name
	}
	return a.pkg.ID
}

func (a *Archive) Run(ctx context.Context, sink connector.Sink, st *connector.Status) error {
	a.started = time.Now()
	pkg, err := a.configured(ctx, sink)
	if err != nil {
		return err
	}
	// PollLoop backs off on transport failures. A new process always handshakes
	// again and reads the last committed cursor before resuming.
	return connector.PollLoop(ctx, st, 5*time.Second, func(ctx context.Context) error {
		s, err := pkg.start(ctx, a.data)
		if err != nil {
			return fmt.Errorf("扩展 %s 启动失败，请检查程序和清单", a.pkg.ID)
		}
		defer s.close()
		a.process.Store(s)
		defer a.process.Store(nil)
		defer a.status.Store(nil)
		defer a.live.Store(nil)
		for {
			var result ConnectorStatus
			err := s.invoke(ctx, "connector.status", ConnectorParams{Contribution: s.contribution}, &result)
			status := result.State
			if err != nil {
				return err
			}
			a.status.Store(&result)
			wait := 30 * time.Second
			if status != "ok" {
				a.live.Store(nil)
				s.writable.Store(nil)
			}
			switch status {
			case "ok":
				st.Syncing()
				if err := a.sync(ctx, sink, s); err != nil {
					return err
				}
				a.refreshOutbound(ctx, s, result.Account)
				a.live.Store(s)
				st.OK()
			case "starting":
				st.Connecting()
				wait = 2 * time.Second
			case "not_signed_in":
				if a.LoginAvailable() {
					st.Fail(errors.New(a.pkg.session.loginHint()))
				} else if a.ID() == LarkxSource {
					st.Fail(errors.New("LarkAgentX 尚未登录，未启用扫码授权"))
				} else {
					st.Fail(errors.New("插件尚未登录"))
				}
			case "error":
				if a.ID() == LarkxSource && pkg.session != nil && pkg.session.saved() {
					st.Fail(errors.New("飞书连接暂不可用，正在重试，已保留登录信息"))
					wait = 5 * time.Second
				} else {
					st.Fail(errors.New("扩展暂不可用"))
				}
			case "not_configured":
				st.Fail(errors.New("扩展未登录或未配置，请检查连接设置"))
			default:
				st.Fail(errors.New("扩展暂不可用"))
			}
			select {
			case <-ctx.Done():
				return ctx.Err()
			case <-s.closed:
				return errors.New("扩展进程断开")
			case <-time.After(wait):
			case <-s.changed:
				// Larkx already coalesces rapid changes. Keep other connectors' polling cadence.
				delay := time.Second
				if a.ID() == LarkxSource {
					delay = 40 * time.Millisecond
				}
				select {
				case <-ctx.Done():
					return ctx.Err()
				case <-time.After(delay):
				}
			}
		}
	})
}

func (s *process) status(ctx context.Context) (string, error) {
	var status ConnectorStatus
	err := s.invoke(ctx, "connector.status", ConnectorParams{Contribution: s.contribution}, &status)
	if err == nil && status.State == "" {
		return "", errors.New("扩展状态无效")
	}
	return status.State, err
}

func (a *Archive) sync(ctx context.Context, sink connector.Sink, s *process) error {
	const key = "archive.changes"
	saved, err := sink.Cursor(ctx, a.ID(), key)
	if err != nil {
		return err
	}
	if a.ID() == LarkxSource {
		// Only installations with an old cursor need to replay retained metadata.
		// A repair failure must not interrupt live synchronization.
		if err := a.repairContent(ctx, sink, s, saved == ""); err != nil && ctx.Err() == nil {
			slog.Warn("飞书历史消息的图片索引更新失败，将在下次同步重试")
		}
	}
	// Keep an explicit first-import flag even for providers whose first page is empty.
	initial := !strings.HasPrefix(saved, "ready:")
	_, cursor, _ := strings.Cut(saved, ":")
	for page := 0; page < 20; page++ {
		var changes ConnectorChangesResult
		req := ConnectorChangesParams{Contribution: s.contribution, Cursor: cursor, Limit: 50}
		if err := s.invoke(ctx, "connector.archive.changes", req, &changes); err != nil {
			return err
		}
		if changes.More && (changes.Next == "" || changes.Next == cursor) {
			return errors.New("扩展分页游标未前进")
		}
		for _, b := range changes.Batches {
			if err := a.ingest(ctx, sink, b, initial); err != nil {
				return err
			}
		}
		if changes.Next != "" {
			cursor = changes.Next
		}
		next := "ready:" + cursor
		if initial && changes.More {
			next = "initial:" + cursor
		}
		if next != saved {
			if err := sink.SetCursor(ctx, a.ID(), key, next); err != nil {
				return err
			}
			saved = next
		}
		if !changes.More {
			return nil
		}
	}
	return nil
}

func (a *Archive) ingest(ctx context.Context, sink connector.Sink, b ConnectorChatBatch, initial bool) error {
	if b.Chat == nil || b.Chat.ID == "" || b.Source != "" && b.Source != a.pkg.Connector.ID {
		return errors.New("扩展返回了无效会话或未启用的来源")
	}
	ch := b.Chat
	kind := connector.KindGroup
	switch ch.Kind {
	case "dm", "bot":
		kind = connector.KindP2P
	case "mail":
		kind = connector.KindMail
	}
	conv := connector.Conversation{ID: connector.ConvID(a.ID(), base64.RawURLEncoding.EncodeToString([]byte(ch.ID))), NativeID: ch.ID, Source: a.ID(), Platform: a.Platform(), Title: ch.Name, Kind: kind}
	if err := sink.UpsertConversation(ctx, conv); err != nil {
		return err
	}
	var messages []connector.Message
	for _, m := range b.Messages {
		msg, ok := archiveMessage(conv, m)
		if !ok {
			continue
		}
		msg.IsBot = msg.IsBot || ch.Bot || ch.Kind == "bot"
		msg.AlreadyRead = initial || ch.Muted
		if !initial && m.Mine && m.Type == "TEXT" && !a.started.IsZero() {
			cfg, since, err := a.CommandDefaults().CommandsFor(ctx, sink, a.ID(), ch.ID)
			if err != nil {
				return err
			}
			if a.started.After(since) {
				since = a.started
			}
			cfg.Attach(&msg, ch.ID, since, "", "")
		}
		messages = append(messages, msg)
	}
	return sink.IngestMessages(ctx, messages)
}

func archiveMessage(conv connector.Conversation, m ConnectorArchiveMessage) (connector.Message, bool) {
	if m.ID == "" || m.At.IsZero() || m.Text == "" && len(m.Media) == 0 {
		return connector.Message{}, false
	}
	msg := connector.Message{ID: connector.ConvID(conv.ID, base64.RawURLEncoding.EncodeToString([]byte(m.ID))), ConversationID: conv.ID, Source: conv.Source,
		SentAt: m.At, Type: connector.TypeText, Text: m.Text, SenderID: m.SenderID, SenderName: m.SenderName, IsSelf: m.Mine,
		IsBot: m.SenderType == "bot" || m.SenderType == "agent", MentionsMe: m.Mentioned}
	setContent(&msg, m)
	if conv.Source == LarkxSource && m.Type == "GENERAL_CALENDAR" && m.Text != "" && !strings.HasPrefix(m.Text, "[GENERAL_CALENDAR") {
		msg.HistoryPlaceholder = "[GENERAL_CALENDAR类型消息]"
	}
	return msg, true
}

func setContent(msg *connector.Message, m ConnectorArchiveMessage) {
	switch strings.ToUpper(m.Type) {
	case "IMAGE", "POST", "STICKER":
		if strings.EqualFold(m.Type, "image") {
			msg.Type = connector.TypeImage
		} else if strings.EqualFold(m.Type, "sticker") {
			msg.Type = connector.TypeSticker
		}
		msg.ImageKeys = m.Media
		msg.ImageCount = len(m.Media)
	case "SYSTEM":
		msg.Type = connector.TypeSystem
	case "FILE":
		msg.Type = connector.TypeFile
	case "CARD":
		msg.Type = connector.TypeCard
	case "AUDIO":
		msg.Type = connector.TypeVoice
	case "MEDIA":
		msg.Type = connector.TypeVideo
	}
}

// A separate cursor repairs one page per round. Never feed history back into
// the new-message path (unread counts, commands, workflow triggers).
func (a *Archive) repairContent(ctx context.Context, sink connector.Sink, s *process, fresh bool) error {
	const key = "archive.content.v1"
	db, ok := sink.(interface {
		RepairContent(context.Context, string, []connector.Message) error
	})
	if !ok {
		return nil
	}
	cursor, err := sink.Cursor(ctx, a.ID(), key)
	if err != nil || cursor == "done" {
		return err
	}
	if fresh {
		return sink.SetCursor(ctx, a.ID(), key, "done")
	}
	var page ConnectorChangesResult
	req := ConnectorChangesParams{Contribution: s.contribution, Cursor: cursor, Limit: 50}
	if err := s.invoke(ctx, "connector.archive.changes", req, &page); err != nil {
		return err
	}
	if page.More && (page.Next == "" || page.Next == cursor) {
		return errors.New("扩展分页游标未前进")
	}
	var rows []connector.Message
	for _, b := range page.Batches {
		if b.Chat == nil || b.Chat.ID == "" || (b.Source != "" && b.Source != s.contribution) {
			continue
		}
		conv := connector.ConvID(a.ID(), base64.RawURLEncoding.EncodeToString([]byte(b.Chat.ID)))
		for _, m := range b.Messages {
			msg := connector.Message{ConversationID: conv, ID: connector.ConvID(conv, base64.RawURLEncoding.EncodeToString([]byte(m.ID))), Type: connector.TypeText}
			setContent(&msg, m)
			if msg.ImageCount != 0 || msg.Type != connector.TypeText {
				rows = append(rows, msg)
			}
		}
	}
	if err := db.RepairContent(ctx, a.ID(), rows); err != nil {
		return err
	}
	if !page.More {
		page.Next = "done"
	}
	return sink.SetCursor(ctx, a.ID(), key, page.Next)
}

func (a *Archive) Image(ctx context.Context, _ string, m connector.Message, index int) ([]byte, error) {
	s := a.live.Load()
	if s == nil || index < 0 || index >= len(m.ImageKeys) {
		return nil, errors.New("扩展图片不可用")
	}
	var media ConnectorMedia
	if err := s.invoke(ctx, "connector.archive.media", ConnectorMediaParams{Contribution: s.contribution, Ref: m.ImageKeys[index]}, &media); err != nil {
		return nil, err
	}
	return connector.ReadImage(base64.NewDecoder(base64.StdEncoding, strings.NewReader(media.Data)))
}
