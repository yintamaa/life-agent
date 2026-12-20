package device

import (
	"context"
	"testing"
	"time"

	connector "github.com/yintamaa/life-agent/pkg/channel"
)

type memSink struct {
	convs map[string]connector.Conversation
	msgs  map[string]connector.Message
}

func newMemSink() *memSink {
	return &memSink{convs: map[string]connector.Conversation{}, msgs: map[string]connector.Message{}}
}

func (s *memSink) UpsertConversation(_ context.Context, c connector.Conversation) error {
	s.convs[c.ID] = c
	return nil
}
func (s *memSink) IngestMessages(_ context.Context, ms []connector.Message) error {
	for _, m := range ms {
		if _, dup := s.msgs[m.ID]; !dup { // like the store: idempotent on id, first write wins
			s.msgs[m.ID] = m
		}
	}
	return nil
}
func (s *memSink) Cursor(context.Context, string, string) (string, error)      { return "", nil }
func (s *memSink) SetCursor(context.Context, string, string, string) error     { return nil }
func (s *memSink) LearnNames(context.Context, string, map[string]string) error { return nil }

// started runs the configured sources against sink and waits until they are attached.
func started(t *testing.T, cfg Config, sink connector.Sink) *Receiver {
	t.Helper()
	r := New(cfg)
	ctx, cancel := context.WithCancel(context.Background())
	t.Cleanup(cancel)
	for _, c := range r.Connectors() {
		go c.Run(ctx, sink, connector.NewStatus(c, nil))
	}
	deadline := time.Now().Add(2 * time.Second)
	for {
		r.mu.Lock()
		ready := r.sink != nil && len(r.statuses) == len(r.Connectors())
		r.mu.Unlock()
		if ready {
			return r
		}
		if time.Now().After(deadline) {
			t.Fatal("sources did not start")
		}
		time.Sleep(5 * time.Millisecond)
	}
}

func TestIngestSMSAndNotification(t *testing.T) {
	sink := newMemSink()
	r := started(t, Config{}, sink)
	at := time.Date(2026, 12, 3, 9, 30, 0, 0, time.Local).UnixMilli()
	batch := Batch{Device: "phone", Items: []Item{
		{Kind: KindSMS, At: at, Address: "95555", Body: "【招商银行】您账户1234于12月03日09:30支出人民币58.00元"},
		{Kind: KindSMS, At: at, Address: "+86 138-0013-8000", Contact: "张三", Body: "晚上吃饭吗"},
		{Kind: KindSMS, At: at, Address: "13800138000", Body: "好的", Sent: true},
		{Kind: KindSMS, At: at, Address: "10690000", Body: "【某某】您的验证码是 482913，5 分钟内有效"},
		{Kind: KindSMS, At: at, Address: "10690001", Body: "【丰巢】您的包裹已到，取件码 12345678"},
		{Kind: KindNotification, At: at, Package: "com.eg.android.AlipayGphone", App: "支付宝", Title: "收款到账", Text: "你已成功收款 10.00 元"},
		{Kind: KindNotification, At: at, Package: "com.x", Title: "", Text: ""},
		{Kind: "unknown", At: at},
	}}
	res, err := r.Ingest(context.Background(), batch)
	if err != nil {
		t.Fatal(err)
	}
	if res.Stored != 5 || res.Skipped != 3 {
		t.Fatalf("result = %+v, want stored 5 skipped 3", res)
	}
	bank := sink.convs["sms:95555"]
	if bank.Title != "招商银行（95555）" || bank.Platform != connector.PlatformSMS || bank.Kind != connector.KindP2P {
		t.Fatalf("bank conversation = %+v", bank)
	}
	person := sink.convs["sms:+8613800138000"]
	if person.Title != "张三" {
		t.Fatalf("person conversation = %+v", person)
	}
	var sawSelf, sawPickup bool
	for _, m := range sink.msgs {
		switch {
		case m.ConversationID == "sms:95555":
			if !m.IsBot {
				t.Errorf("bank SMS should be a bot message")
			}
		case m.ConversationID == "sms:+8613800138000" && !m.IsSelf:
			if m.IsBot || m.SenderName != "张三" {
				t.Errorf("person SMS = %+v", m)
			}
		case m.ConversationID == "sms:+8613800138000" && m.IsSelf:
			// typed as 138…, received from +86 138…: one conversation
			sawSelf = m.SenderName == "我"
		case m.ConversationID == "sms:10690001":
			sawPickup = true
		case m.ConversationID == "notification:com.eg.android.AlipayGphone":
			if m.SenderName != "收款到账" || m.Text != "你已成功收款 10.00 元" || !m.IsBot {
				t.Errorf("notification = %+v", m)
			}
		}
	}
	if !sawSelf || !sawPickup {
		t.Fatalf("self=%v pickup=%v", sawSelf, sawPickup)
	}

	// Re-sending the same batch must not create new messages.
	if _, err := r.Ingest(context.Background(), batch); err != nil {
		t.Fatal(err)
	}
	if len(sink.msgs) != 5 {
		t.Fatalf("resend created duplicates: %d messages", len(sink.msgs))
	}
}

func TestNotificationDedupWithinMinute(t *testing.T) {
	sink := newMemSink()
	r := started(t, Config{}, sink)
	base := time.Date(2026, 12, 3, 9, 30, 5, 0, time.Local)
	n := func(at time.Time, text string) Item {
		return Item{Kind: KindNotification, At: at.UnixMilli(), Package: "p", App: "P", Title: "t", Text: text}
	}
	_, err := r.Ingest(context.Background(), Batch{Items: []Item{
		n(base, "a"), n(base.Add(20*time.Second), "a"), // same minute, same text: one
		n(base.Add(30*time.Second), "b"), // different text
		n(base.Add(2*time.Minute), "a"),  // later minute
	}})
	if err != nil {
		t.Fatal(err)
	}
	if len(sink.msgs) != 3 {
		t.Fatalf("messages = %d, want 3", len(sink.msgs))
	}
}

func TestBadTimestampKeepsStableID(t *testing.T) {
	sink := newMemSink()
	r := started(t, Config{}, sink)
	now := time.Now()
	r.now = func() time.Time { return now }
	item := Item{Kind: KindSMS, At: 0, Address: "95588", Body: "【工商银行】支出 10 元"}
	if _, err := r.Ingest(context.Background(), Batch{Items: []Item{item}}); err != nil {
		t.Fatal(err)
	}
	r.now = func() time.Time { return now.Add(time.Hour) } // a retry an hour later
	if _, err := r.Ingest(context.Background(), Batch{Items: []Item{item}}); err != nil {
		t.Fatal(err)
	}
	if len(sink.msgs) != 1 {
		t.Fatalf("retry with a bad timestamp created %d messages", len(sink.msgs))
	}
	for _, m := range sink.msgs {
		if !m.SentAt.Equal(now) {
			t.Fatalf("shown time = %v, want the time of first ingest", m.SentAt)
		}
	}
}

func TestKeepOTP(t *testing.T) {
	sink := newMemSink()
	r := started(t, Config{KeepOTP: true}, sink)
	res, err := r.Ingest(context.Background(), Batch{Items: []Item{{Kind: KindSMS, At: 1, Address: "106", Body: "验证码 1234"}}})
	if err != nil || res.Stored != 1 {
		t.Fatalf("res=%+v err=%v", res, err)
	}
}

func TestIngestBeforeStart(t *testing.T) {
	if _, err := New(Config{}).Ingest(context.Background(), Batch{}); err != ErrNotRunning {
		t.Fatalf("err = %v", err)
	}
}

func TestTooMany(t *testing.T) {
	r := started(t, Config{}, newMemSink())
	if _, err := r.Ingest(context.Background(), Batch{Items: make([]Item, MaxItems+1)}); err != ErrTooMany {
		t.Fatalf("err = %v", err)
	}
}

func TestIsOTP(t *testing.T) {
	for text, want := range map[string]bool{
		"【某银行】验证码 482913，请勿泄露":                      true,
		"Your verification code is 123456":          true,
		"Your code is 8841":                         true,
		"G-123456 is your Google verification code": true,
		"【菜鸟驿站】取件码 3-2-1024，请及时取件":                  false,
		"您的快递已到驿站，凭取件码 5566 取件":                     false,
		"您尾号 1234 的卡支出 58 元":                        false,
		"验证码已发送":                                    false,
		"您的登录验证码为 123456，请登录后查看取件信息":                true,
		"您的快递已到，取件验证码 5566":                         false,
		"Your pickup code is 4821":                  false,
	} {
		if got := IsOTP(text); got != want {
			t.Errorf("IsOTP(%q) = %v, want %v", text, got, want)
		}
	}
}

func TestIsPersonalNumber(t *testing.T) {
	for addr, want := range map[string]bool{
		"13800138000":    true,
		"+8613800138000": true,
		"+14155550100":   true,
		"95588":          false,
		"1069012345678":  false,
		"10086":          false,
		"Google":         false,
	} {
		if got := IsPersonalNumber(addr); got != want {
			t.Errorf("IsPersonalNumber(%q) = %v, want %v", addr, got, want)
		}
	}
}

func TestNormalizeAddress(t *testing.T) {
	for in, want := range map[string]string{
		"+86 138-0013-8000": "+8613800138000",
		"008613800138000":   "+8613800138000",
		"8613800138000":     "+8613800138000",
		"13800138000":       "+8613800138000",
		" 95588 ":           "95588",
		"Google":            "Google",
	} {
		if got := normalizeAddress(in); got != want {
			t.Errorf("normalizeAddress(%q) = %q, want %q", in, got, want)
		}
	}
}

func TestSignature(t *testing.T) {
	for in, want := range map[string]string{
		"【招商银行】您的账户…":  "招商银行",
		"您的账户…【中国移动】":  "中国移动",
		"[Apple] code": "Apple",
		"没有签名":         "",
	} {
		if got := Signature(in); got != want {
			t.Errorf("Signature(%q) = %q, want %q", in, got, want)
		}
	}
}

func TestSelectedIMNotifications(t *testing.T) {
	sink := newMemSink()
	r := started(t, Config{IMApps: map[string]string{"example.chat": "Chat"}}, sink)
	if len(r.Connectors()) != 3 {
		t.Fatal("source missing")
	}
	b := Batch{Items: []Item{
		{Kind: KindNotification, Package: "example.chat", Title: "A", Text: "one"},
		{Kind: KindNotification, Package: "example.chat", Title: "A", Text: "two"},
		{Kind: KindNotification, Package: "example.chat", Title: "B", Text: "one"},
		{Kind: KindNotification, Package: "example.chat", Title: "B", Text: "验证码 456789"},
		{Kind: KindNotification, Package: "example.other", Title: "A", Text: "one"},
	}}
	for range 2 {
		res, err := r.Ingest(t.Context(), b)
		if err != nil || res.Skipped != 1 {
			t.Fatalf("%+v %v", res, err)
		}
	}
	if len(sink.msgs) != 4 || len(sink.convs) != 3 {
		t.Fatalf("%+v", sink.convs)
	}
	var n int
	for _, c := range sink.convs {
		if c.Source == "notification:example.chat" {
			n++
		}
	}
	if n != 2 {
		t.Fatal(n)
	}
}

func TestPerSourceReceipt(t *testing.T) {
	r := started(t, Config{IMApps: map[string]string{"com.tencent.mm": "微信", "com.tencent.mobileqq": "QQ"}}, newMemSink())
	first := "notification:com.tencent.mm"
	for _, body := range []string{"", "验证码 123456", "收到新消息"} {
		item := Item{Kind: KindNotification, Package: "com.tencent.mm", Text: body}
		res, err := r.Ingest(t.Context(), Batch{Items: []Item{item}})
		if err != nil {
			t.Fatal(err)
		}
		for id, st := range r.statuses {
			snapshot := st.Snapshot()
			want := id == first && body == "收到新消息"
			if (snapshot.State == connector.StateOK) != want || (snapshot.LastSyncAt != nil) != want {
				t.Fatalf("unexpected sync status for %s after %+v: %+v", id, res, snapshot)
			}
		}
	}
}
