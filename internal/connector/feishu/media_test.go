package feishu

import (
	"context"
	"errors"
	"io"
	"os"
	"path/filepath"
	"testing"

	"github.com/yintamaa/life-agent/internal/connector"
	"github.com/yintamaa/life-agent/internal/model"
)

func TestNativeMessageActions(t *testing.T) {
	bin := filepath.Join(t.TempDir(), "fake-lark")
	script := `#!/bin/sh
case "$*" in
 "auth status --json") echo '{"identities":{"user":{"available":true,"openId":"test","scope":"im:message im:message.send_as_user"}}}' ;;
 "im +messages-send --as user --chat-id chat --text=--hello") echo '{"ok":true}' ;;
 "im +messages-reply --as user --message-id om_test --text=hello world") echo '{"ok":true}' ;;
 "api GET /open-apis/im/v1/messages/om_movie --as user --params {}") echo '{"ok":true,"data":{"items":[{"message_id":"om_movie","msg_type":"media","body":{"content":"{\\"file_key\\":\\"file_movie\\",\\"image_key\\":\\"img_two\\"}"}}]}}' ;;
 "im +messages-resources-download --as user --message-id om_movie --file-key file_movie --type file --output ./file.bin") printf movie > file.bin ;;
 "api GET /open-apis/im/v1/messages/om_test --as user --params {}") echo '{"ok":true,"data":{"items":[{"message_id":"om_test","msg_type":"image","body":{"content":"{\\"image_key\\":\\"img_two\\"}"}}]}}' ;;
 "im +messages-resources-download --as user --message-id om_test --file-key img_two --type image --output ./image.bin") printf image > image.bin ;;
 *) exit 1 ;;
esac`
	if err := os.WriteFile(bin, []byte(script), 0700); err != nil {
		t.Fatal(err)
	}
	c := New(Config{CLIPath: bin, Send: true})
	ctx := context.Background()
	if c.CanSend() || !errors.Is(c.Send(ctx, "chat", "--hello"), connector.ErrSendUnsupported) {
		t.Fatal("unverified send")
	}
	if err := c.loadSelf(ctx); err != nil || !c.CanSend() {
		t.Fatal(err)
	}
	if err := c.Send(ctx, "chat", "--hello"); err != nil {
		t.Fatal(err)
	}
	if err := c.Reply(ctx, "chat", "om_test", "hello world"); err != nil {
		t.Fatal(err)
	}
	it := message{MsgType: "post", MessageID: "om_test"}
	it.Body.Content = `{"content":[[{"tag":"img","image_key":"img_one"},{"tag":"img","image_key":"img_two"}]]}`
	m := c.normalize(model.Conversation{}, it, 0)
	if m.ImageCount != 2 {
		t.Fatal(m)
	}
	m.ID = it.MessageID
	for _, i := range []int{1, 0} {
		b, err := c.Image(ctx, "chat", m, i)
		if err != nil || string(b) != "image" {
			t.Fatalf("%d: %s %v", i, b, err)
		}
		m.ImageKeys = nil // old archive
	}
	movie, err := c.Video(ctx, "chat", model.Message{Type: model.TypeVideo, ID: "om_movie"})
	if err != nil {
		t.Fatal(err)
	}
	defer movie.Close()
	if b, err := io.ReadAll(movie); err != nil || string(b) != "movie" {
		t.Fatal(string(b), err)
	}
	for _, id := range []string{"om_test", "om_movie/../foo", "img_movie"} {
		if _, err := c.Video(ctx, "chat", model.Message{Type: model.TypeVideo, ID: id}); err == nil {
			t.Fatal(id)
		}
	}
}

func TestUserGrants(t *testing.T) {
	bin := filepath.Join(t.TempDir(), "lark")
	c := New(Config{CLIPath: bin, Send: true})
	for _, tc := range []struct {
		scope string
		ok    bool
	}{
		{"im:message:readonly im:message.send_as_user", false},
		{"im:message im:message.send_as_user", true},
		{"im:message", false},
	} {
		script := `#!/bin/sh
echo '{"identities":{"user":{"available":true,"openId":"test","scope":"` + tc.scope + `"}}}'`
		if err := os.WriteFile(bin, []byte(script), 0700); err != nil {
			t.Fatal(err)
		}
		if err := c.loadSelf(context.Background()); err != nil {
			t.Fatal(err)
		}
		if c.CanSend() != tc.ok || (c.SendBlockedReason() == "") != tc.ok {
			t.Fatal(tc.scope)
		}
	}
}

func TestRecheckAccountAtSend(t *testing.T) {
	bin := filepath.Join(t.TempDir(), "account")
	set := func(id string) {
		code := `#!/bin/sh
if [ "$1" != "auth" ]; then echo '{"ok":true}'; exit 0; fi
echo '{"identities":{"user":{"available":true,"openId":"` + id + `","scope":"im:message im:message.send_as_user"}}}'`
		if err := os.WriteFile(bin, []byte(code), 0700); err != nil {
			t.Fatal(err)
		}
	}
	set("first")
	c := New(Config{CLIPath: bin, Send: true})
	if err := c.loadSelf(t.Context()); err != nil || !c.CanSend() {
		t.Fatal(err)
	}
	set("second")
	if err := c.Send(t.Context(), "chat", "test"); !errors.Is(err, connector.ErrSendUnsupported) || c.CanSend() {
		t.Fatal("account changed", err)
	}
}
