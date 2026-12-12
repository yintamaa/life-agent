package slack

import (
	"context"
	"encoding/json"
	"errors"
	"net/url"
	"strings"
	"time"

	"github.com/yintamaa/life-agent/internal/connector"
	"github.com/yintamaa/life-agent/internal/connector/internal/botapi"
	"github.com/yintamaa/life-agent/internal/model"
)

type historyReader interface {
	ListMessages(context.Context, string, time.Time, int) ([]model.Message, error)
}
type watch struct {
	Since  int64
	Next   int
	Latest map[string]string
}

// One read per polling round across the whole allowlist. Looking at recent
// roots, not only those with a reply_count, also discovers the first reply
// to a message already in the local archive.
func (c *Client) syncThread(ctx context.Context, sink connector.Sink, channel string) error {
	reader, ok := sink.(historyReader)
	if !ok {
		return errors.New("无法读取本地 Slack 消息")
	}
	conv := model.ConvID(c.ID(), channel)
	rows, err := reader.ListMessages(ctx, conv, time.Time{}, 500)
	if err != nil {
		return err
	}
	key := "threads:" + channel
	saved, err := sink.Cursor(ctx, c.ID(), key)
	if err != nil {
		return err
	}
	var state watch
	if saved != "" {
		if err := json.Unmarshal([]byte(saved), &state); err != nil {
			return err
		}
	} else {
		state.Since = time.Now().UnixMilli()
	}
	store := func() error {
		data, err := json.Marshal(state)
		if err != nil {
			return err
		}
		return sink.SetCursor(ctx, c.ID(), key, string(data))
	}
	seen := make(map[string]string)
	var roots []string
	for i := len(rows) - 1; i >= 0 && len(roots) < c.cfg.ThreadLimit; i-- {
		ts, ok := strings.CutPrefix(rows[i].ID, conv+":")
		if !ok || strings.Contains(ts, ":") {
			continue
		}
		if _, err := time.ParseDuration(ts + "s"); err != nil {
			continue
		}
		roots = append(roots, ts)
		seen[ts] = state.Latest[ts]
	}
	state.Latest = seen
	if saved == "" {
		if err := store(); err != nil {
			return err
		}
	}
	if len(roots) == 0 {
		return nil
	}
	index := state.Next % len(roots)
	root := roots[index]
	state.Next = (index + 1) % len(roots)
	q := url.Values{"channel": {channel}, "ts": {root}, "limit": {"15"}}
	if ts := seen[root]; ts != "" {
		q.Set("oldest", ts)
	}
	var reply struct{ Messages []message }
	if err := botapi.Call(ctx, c.endpoint+"conversations.replies?"+q.Encode(), c.token, nil, &reply); err != nil {
		// A removed root or a permission error should not block all other threads.
		if e := store(); e != nil {
			return errors.Join(err, e)
		}
		if errors.Is(err, botapi.ErrThreadNotFound) {
			return nil
		}
		return err
	}
	var batch []model.Message
	last, _ := time.ParseDuration(seen[root] + "s")
	for _, m := range reply.Messages {
		if m.Type != "message" || m.TS == root {
			continue
		}
		if m.Thread != "" && m.Thread != root {
			return errors.New("Slack 线程来源不匹配")
		}
		m.Thread = root
		msg, err := c.normalize(channel, m)
		if err != nil {
			return err
		}
		if ts := time.Duration(msg.SentAt.UnixNano()); ts > last {
			last, seen[root] = ts, m.TS
		}
		msg.AlreadyRead = msg.SentAt.UnixMilli() <= state.Since
		batch = append(batch, msg)
	}
	if len(batch) > 0 {
		if err := sink.IngestMessages(ctx, batch); err != nil {
			return err
		}
	}
	return store()
}
