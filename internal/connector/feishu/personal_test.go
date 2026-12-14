package feishu

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	p "github.com/yintamaa/life-agent/internal/connector/feishu/persona"
	"github.com/yintamaa/life-agent/internal/model"
	"github.com/yintamaa/life-agent/internal/store"
	"github.com/yintamaa/life-agent/internal/triage"
)

func TestPersonalCommand(t *testing.T) {
	cmd := CommandConfig{Agent: "dev", Chats: []string{"chat"}}
	for _, tc := range []struct{ text, want string }{
		{"/agent: summarize", "summarize"}, {"@dev /AI：查一下", "查一下"}, {"/agent\nnext", "next"}, {"/aim now", ""}, {"/ai", ""}, {"/ai generated\n🤖 AI 代答，仅供参考", ""}, {"/ai generated 🤖", ""}, {"/ai x", "x"}, {"/stop", ""},
	} {
		m := model.Message{Text: tc.text, SentAt: time.Now(), IsSelf: true, Type: model.TypeText, SenderID: "self"}
		cmd.attach(&m, "chat", time.Now().Add(-time.Minute), "", "")
		if tc.want == "" && m.Command != nil || tc.want != "" && (m.Command == nil || m.Command.Request != tc.want) {
			t.Errorf("%q -> %#v", tc.text, m.Command)
		}
	}
	for _, bad := range []string{"old", "other", "bot", "restart", "wrongchat", "forward"} {
		m := model.Message{Text: "/ai test", SentAt: time.Now(), IsSelf: true, Type: model.TypeText, SenderID: "self"}
		start := time.Now().Add(-time.Hour)
		chat := "chat"
		switch bad {
		case "old":
			m.SentAt = m.SentAt.Add(-11 * time.Minute)
		case "other":
			m.IsSelf = false
		case "bot":
			m.IsBot = true
		case "restart":
			start = time.Now().Add(time.Minute)
		case "wrongchat":
			chat = "other"
		case "forward":
			m.Type = model.TypeCard
		}
		cmd.attach(&m, chat, start, "", "")
		if m.Command != nil {
			t.Error(bad)
		}
	}
}

func TestPersonalMessaging(t *testing.T) {
	ctx := t.Context()
	t.Setenv(PersonalTokenEnv, "test-only")
	var swapped, deny, unknown, unsafeMedia atomic.Bool
	var sends atomic.Int32
	const root = "/api/v1/messaging"
	var lastKey atomic.Value
	service := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer test-only" || r.URL.Path != root && r.URL.Query().Get("account") != "bound" {
			t.Error("missing credentials or account")
			w.WriteHeader(403)
			return
		}
		write := func(x any) { json.NewEncoder(w).Encode(x) }
		switch r.URL.Path {
		case root:
			caps := []string{"send"}
			if deny.Load() {
				caps = []string{"read_only"}
			}
			write(p.MessagingSources{Sources: []p.MessagingSource{{ID: "lark", Capabilities: caps}}})
		case root + "/lark/status":
			write(p.MessagingStatus{Configured: true, Connected: true, SignedIn: true})
		case root + "/lark/me":
			id := "self"
			if swapped.Load() {
				id = "other"
			}
			write(p.MessagingMe{Account: "bound", UserID: id})
		case root + "/lark/conversations":
			write(p.MessagingConversationPage{Account: "bound", Conversations: []p.MessagingConversation{{ID: "chat", Name: "demo", Kind: "topic_group"}}})
		case root + "/lark/conversations/chat/messages":
			if r.Method == "POST" {
				sends.Add(1)
				var out p.MessagingOutgoing
				if json.NewDecoder(r.Body).Decode(&out) != nil || out.ExpectUser != "self" || out.ReplyTo != "command" || !out.Thread || out.Text != "answer" || len(out.ClientID) != 36 {
					t.Errorf("unexpected outgoing %#v", out)
				}
				if prev := lastKey.Load(); prev != nil && prev != out.ClientID {
					t.Error("unstable operation key")
				}
				lastKey.Store(out.ClientID)
				if unknown.Load() {
					write(p.MessagingSendReceipt{})
					return
				}
				write(p.MessagingSendReceipt{MessageID: "ack"})
				return
			}
			base := p.MessagingMessage{ID: "base", Text: "/ai ignored", Position: "1", Mine: true, CreatedAt: time.Now(), Sender: p.MessagingPerson{Kind: "user", ID: "self"}, Parts: []p.MessagingPart{{Kind: "text"}}}
			page := p.MessagingMessagePage{Account: "bound", Topic: true}
			switch r.URL.Query().Get("after") {
			case "":
				page.Messages = []p.MessagingMessage{base}
			case "1":
				base.ID, base.Text, base.Position = "command", "/ai summarize", "2"
				base.ReplyTo = &p.MessagingReplyTo{ID: "base"}
				page.Messages = []p.MessagingMessage{base}
				page.HasNewer = true
				page.NewerCursor = "next"
			case "next":
				base.ID, base.Text, base.Position, base.Private = "secret", "private", "3", true
				page.Messages = []p.MessagingMessage{base}
			case "3":
			default:
				t.Error("bad cursor")
			}
			write(page)
		case root + "/lark/messages/command":
			media := "messages/command/media/photo?account=other"
			if unsafeMedia.Load() {
				media = "https://invalid.example/secret"
			}
			write(p.MessagingMessageAnswer{Account: "bound", Message: p.MessagingMessage{ID: "command", Parts: []p.MessagingPart{{Kind: "image", Media: media}, {Kind: "video", Media: "media/clip"}}}})
		case root + "/lark/messages/command/media/photo":
			io.WriteString(w, "photo")
		case root + "/lark/media/clip":
			io.WriteString(w, "clip")
		case root + "/lark/messages/ack":
			write(p.MessagingMessageAnswer{Account: "bound", Message: p.MessagingMessage{ID: "ack", Mine: true, Sender: p.MessagingPerson{ID: "self"}, ClientID: lastKey.Load().(string)}})
		default:
			t.Error("unexpected endpoint", r.URL.Path)
			w.WriteHeader(404)
		}
	}))
	defer service.Close()
	cfg := Config{Send: true, Personal: &PersonalConfig{Endpoint: service.URL, Account: "bound", UserID: "self", SendChats: []string{"chat"}}, Commands: CommandConfig{Agent: "dev", Chats: []string{"chat"}}}
	c, err := NewPersonal(cfg)
	if err != nil {
		t.Fatal(err)
	}
	tri, _ := triage.New(triage.Config{})
	db, err := store.Open(filepath.Join(t.TempDir(), "test.db"), tri)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	for i := 0; i < 3; i++ {
		if err := c.sync(ctx, db); err != nil {
			t.Fatal(err)
		}
		runs, err := db.WorkflowRuns(ctx, false)
		if err != nil || len(runs) != min(1, i) {
			t.Fatalf("cycle %d: %#v %v", i, runs, err)
		}
		if i > 0 && (runs[0].Instruction != "summarize" || !strings.Contains(runs[0].Trigger.Text, "/ai ignored") || runs[0].State != store.RunWaiting) {
			t.Fatal(runs)
		}
	}
	conv, err := db.GetConversation(ctx, model.ConvID(c.ID(), "chat"))
	if err != nil {
		t.Fatal(err)
	}
	msgs, err := db.ListMessages(ctx, conv.ID, time.Time{}, 10)
	if err != nil || len(msgs) != 2 {
		t.Fatal("private message persisted", err)
	}
	if !c.CanSendTo("chat") || c.CanSendTo("other") {
		t.Fatal("send scope")
	}
	m := model.Message{ID: "command"}
	img, err := c.Image(ctx, "chat", m, 0)
	if err != nil || string(img) != "photo" {
		t.Fatal(err, string(img))
	}
	unsafeMedia.Store(true)
	if _, err = c.Image(ctx, "chat", m, 0); err == nil {
		t.Fatal("external media permitted")
	}
	f, err := c.Video(ctx, "chat", m)
	if err != nil {
		t.Fatal(err)
	}
	b, err := io.ReadAll(f)
	f.Close()
	if err != nil || string(b) != "clip" {
		t.Fatal(err)
	}
	send := func() error { return c.SendOnce(ctx, "chat", "command", "answer", "stable") }
	if err = send(); err != nil {
		t.Fatal(err)
	}
	unknown.Store(true)
	if err = send(); err == nil || sends.Load() != 2 {
		t.Fatal("missing receipt retried or accepted")
	}
	swapped.Store(true)
	if send() == nil || c.CanSend() || sends.Load() != 2 {
		t.Fatal("sent after account swap")
	}
	swapped.Store(false)
	deny.Store(true)
	if c.sync(ctx, db) != nil || c.CanSend() {
		t.Fatal("read-only source must stay connected")
	}
	if c.Send(context.Background(), "chat", "test") == nil || sends.Load() != 2 {
		t.Fatal("sent while read-only")
	}
}

func TestCLICommandFromReadOnlyAccount(t *testing.T) {
	ctx := t.Context()
	tri, _ := triage.New(triage.Config{})
	dir := t.TempDir()
	db, err := store.Open(filepath.Join(dir, "hub.db"), tri)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	bin := filepath.Join(dir, "test-lark")
	c := New(Config{CLIPath: bin, Commands: CommandConfig{Agent: "dev", Chats: []string{"chat"}}})
	c.started = time.Now().Add(-time.Minute)
	c.selfID = "self"
	c.names.Store("self", "我")
	conv := model.Conversation{ID: "feishu:chat", NativeID: "chat", Source: "feishu", Platform: model.PlatformFeishu, Title: "Test", Kind: model.KindGroup}
	if err = db.UpsertConversation(ctx, conv); err != nil {
		t.Fatal(err)
	}
	sync := func(id string, updated bool) {
		item := message{MessageID: id, MsgType: "text", CreateTime: strconv.FormatInt(time.Now().UnixMilli(), 10), Updated: updated, ParentID: "history"}
		item.Sender.ID, item.Sender.SenderType = "self", "user"
		item.Body.Content = `{"text":"/ai 分析"}`
		data, err := json.Marshal(map[string]any{"ok": true, "data": map[string]any{"items": []message{item}}})
		if err != nil {
			t.Fatal(err)
		}
		if err = os.WriteFile(bin, []byte("#!/bin/sh\ncat <<'EOF'\n"+string(data)+"\nEOF\n"), 0700); err != nil {
			t.Fatal(err)
		}
		if err = c.syncChat(ctx, db, conv); err != nil {
			t.Fatal(err)
		}
	}
	sync("history", false)
	c.initialized = true
	sync("edit", true)
	sync("new", false)
	sync("new", false)
	runs, err := db.WorkflowRuns(ctx, false)
	if err != nil || len(runs) != 1 || runs[0].Trigger.MessageID != "feishu:new" || runs[0].Instruction != "分析" || c.CanSend() {
		t.Fatal(err, runs)
	}
}
