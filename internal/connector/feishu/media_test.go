package feishu

import (
	"context"
	"os"
	"path/filepath"
	"testing"

	"github.com/yintamaa/life-agent/internal/model"
)

func TestNativeMessageActions(t *testing.T) {
	bin := filepath.Join(t.TempDir(), "fake-lark")
	script := `#!/bin/sh
case "$*" in
 "im +messages-reply --as user --message-id om_test --text hello world") echo '{"ok":true}' ;;
 "api GET /open-apis/im/v1/messages/om_test --as user --params {}") echo '{"ok":true,"data":{"items":[{"message_id":"om_test","msg_type":"image","body":{"content":"{\\"image_key\\":\\"img_two\\"}"}}]}}' ;;
 "im +messages-resources-download --as user --message-id om_test --file-key img_two --type image --output ./image.bin") printf image > image.bin ;;
 *) exit 1 ;;
esac`
	if err := os.WriteFile(bin, []byte(script), 0700); err != nil {
		t.Fatal(err)
	}
	c := New(Config{CLIPath: bin, Send: true})
	ctx := context.Background()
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
}
