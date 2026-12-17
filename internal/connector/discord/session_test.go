package discord

import (
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/bwmarrin/discordgo"
	"github.com/yintamaa/life-agent/internal/store"
	"github.com/yintamaa/life-agent/internal/triage"
	connector "github.com/yintamaa/life-agent/pkg/channel"
)

type offlineTransport func(*http.Request) (*http.Response, error)

func (f offlineTransport) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }

func TestDiscordHistoryLiveAndReply(t *testing.T) {
	ctx := t.Context()
	tri, _ := triage.New(triage.Config{})
	db, err := store.Open(filepath.Join(t.TempDir(), "test.db"), tri)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	s, err := discordgo.New("Bot fixture")
	if err != nil {
		t.Fatal(err)
	}
	var sends int
	s.Client = &http.Client{Transport: offlineTransport(func(r *http.Request) (*http.Response, error) {
		path := r.URL.Path
		var body string
		switch {
		case strings.HasSuffix(path, "/guilds/1/channels"):
			body = `[{"id":"10","type":0,"name":"general"}]`
		case strings.HasSuffix(path, "/guilds/1/threads/active"):
			body = `{"threads":[{"id":"11","type":11,"parent_id":"10","name":"thread"}]}`
		case strings.HasSuffix(path, "/messages") && r.Method == "GET":
			if r.URL.Query().Get("after") == "" {
				t.Fatal("history has no cursor")
			}
			for _, id := range []string{"10", "11", "12"} {
				if strings.HasSuffix(path, "/channels/"+id+"/messages") {
					body = `[{"id":"` + id + `01","channel_id":"` + id + `","content":"hello","author":{"id":"42","username":"example"},"timestamp":"2026-01-01T01:00:00Z"}]`
				}
			}
		case strings.HasSuffix(path, "/channels/11/messages") && r.Method == "POST":
			var msg discordgo.MessageSend
			if err := json.NewDecoder(r.Body).Decode(&msg); err != nil {
				t.Fatal(err)
			}
			if msg.Content != "hello" || msg.AllowedMentions == nil || len(msg.AllowedMentions.Parse) > 0 {
				t.Fatal("unexpected message or mentions")
			}
			if sends == 0 && (msg.Reference == nil || msg.Reference.MessageID != "1101" || msg.Reference.ChannelID != "11") {
				t.Fatal("wrong reply target")
			}
			if sends == 1 && msg.Reference != nil {
				t.Fatal("unexpected reply")
			}
			sends++
			body = `{"id":"1120"}`
		}
		if body == "" {
			t.Fatalf("unexpected request %s", path)
		}
		return &http.Response{StatusCode: 200, Header: http.Header{}, Body: io.NopCloser(strings.NewReader(body)), Request: r}, nil
	})}
	c := New(Config{Guilds: []string{"1"}})
	c.sess, c.sink = s, db
	dm := &discordgo.Channel{ID: "12", Type: discordgo.ChannelTypeDM, Recipients: []*discordgo.User{{ID: "42", Username: "example"}}}
	if err := c.backfill(ctx, &discordgo.Ready{Guilds: []*discordgo.Guild{{ID: "1"}, {ID: "2"}}, PrivateChannels: []*discordgo.Channel{dm}}); err != nil {
		t.Fatal(err)
	}
	for _, id := range []string{"10", "11", "12"} {
		rows, err := db.MessagePage(ctx, "discord:"+id, time.Time{}, "", 50)
		if err != nil || len(rows) != 1 || rows[0].ID != "discord:"+id+"01" {
			t.Fatal(id, rows, err)
		}
	}
	if err := s.State.ChannelAdd(dm); err != nil {
		t.Fatal(err)
	}
	event := &discordgo.Message{ID: "1202", ChannelID: "12", Author: &discordgo.User{ID: "42"}, Content: "second", Timestamp: time.Now()}
	for range 2 {
		if err := c.ingestLive(ctx, event); err != nil {
			t.Fatal(err)
		}
	}
	if rows, err := db.MessagePage(ctx, "discord:12", time.Time{}, "", 50); err != nil || len(rows) != 2 {
		t.Fatal(rows, err)
	}
	if err := c.Send(ctx, "11", "hello"); !errors.Is(err, connector.ErrSendUnsupported) {
		t.Fatal(err)
	}
	c.cfg.Send = true
	if err := c.Reply(ctx, "11", "1101", "hello"); err != nil {
		t.Fatal(err)
	}
	if err := c.Send(ctx, "11", "hello"); err != nil || sends != 2 {
		t.Fatal(err, sends)
	}
}
