package api

import (
	"context"
	"strings"
	"testing"
	"time"

	"github.com/yintamaa/life-agent/internal/model"
)

type mediaFake struct {
	*fakeConn
	chat, id, text string
}

func (f *mediaFake) Reply(_ context.Context, chat, id, text string) error {
	f.chat, f.id, f.text = chat, id, text
	f.sends.Add(1)
	return nil
}
func (f *mediaFake) Image(_ context.Context, chat string, m model.Message, i int) ([]byte, error) {
	if chat == "c" && m.ID == "pic" && m.ImageKeys[i] == "secret" {
		return []byte("\x89PNG\r\n\x1a\n"), nil
	}
	return []byte("<html>bad</html>"), nil
}

func TestMessageActions(t *testing.T) {
	s, st, fc := setup(t)
	f := &mediaFake{fakeConn: fc}
	s.Connectors["x"] = f
	ctx := context.Background()
	if err := st.UpsertConversation(ctx, model.Conversation{ID: "x:d", NativeID: "d", Source: "x", Platform: "feishu", Kind: "p2p", Title: "D"}); err != nil {
		t.Fatal(err)
	}
	if err := st.IngestMessages(ctx, []model.Message{{ID: "x:pic", ConversationID: "x:c", Source: "x", Type: "text", Text: "post", ImageCount: 2, ImageKeys: []string{"secret", "bad"}, SentAt: time.Now()}}); err != nil {
		t.Fatal(err)
	}
	h := s.Handler()
	base := "/api/conversations/x:c"
	if w := do(h, "GET", base+"/messages", "", nil); w.Code != 200 || strings.Contains(w.Body.String(), "secret") || !strings.Contains(w.Body.String(), `"image_count":2`) {
		t.Fatal(w.Body)
	}
	for path, status := range map[string]int{"c/messages/x:pic/images/0": 200, "c/messages/x:pic/images/1": 415, "c/messages/x:pic/images/2": 404, "d/messages/x:pic/images/0": 404, "c/messages/x:1/images/0": 404} {
		w := do(h, "GET", "/api/conversations/x:"+path, "", nil)
		if w.Code != status || status == 200 && w.Header().Get("Content-Type") != "image/png" {
			t.Fatalf("%s: %d %v", path, w.Code, w.Header())
		}
	}
	body := `{"text":"ok","reply_to":"x:pic"}`
	if w := do(h, "POST", "/api/conversations/x:d/send", body, nil); w.Code != 404 {
		t.Fatal(w.Code)
	}
	for range 2 {
		if w := do(h, "POST", base+"/send", body, map[string]string{"Idempotency-Key": "same"}); w.Code != 204 {
			t.Fatal(w.Code)
		}
	}
	if f.chat != "c" || f.id != "pic" || f.text != "ok" || f.sends.Load() != 1 {
		t.Fatal("wrong reply or duplicate")
	}
}
