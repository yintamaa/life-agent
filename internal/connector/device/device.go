// Package device receives what a phone app reports — SMS and the
// notifications of whitelisted apps — and stores them like any other source.
//
// Unlike the other connectors it does not pull: the Android app POSTs
// batches to /api/device/ingest from its local outbox and deletes them once
// the hub answers 2xx. Message ids are derived from content on the hub, so
// retries and re-sent backfills are idempotent.
package device

import (
	"context"
	"crypto/sha1"
	"encoding/hex"
	"errors"
	"fmt"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	connector "github.com/yintamaa/life-agent/pkg/channel"
)

// Config is the `device:` section of config.yaml.
type Config struct {
	Enabled bool `yaml:"enabled"`
	// KeepOTP stores verification-code SMS too. Off by default: codes are
	// short-lived secrets and should not end up in the archive.
	KeepOTP bool `yaml:"keep_otp"`
	// Explicitly selected IM notifications get a separate read-only inbox per app.
	IMApps map[string]string `yaml:"im_apps"`
}

// Item kinds.
const (
	KindSMS          = "sms"
	KindNotification = "notification"
)

// Item is one record reported by a phone.
type Item struct {
	Kind string `json:"kind"`
	At   int64  `json:"at"` // unix milliseconds
	// SMS
	Address string `json:"address,omitempty"`
	Contact string `json:"contact,omitempty"` // contact name, when the phone knows it
	Body    string `json:"body,omitempty"`
	Sent    bool   `json:"sent,omitempty"` // in the sent box (you wrote it)
	// Notification
	Package string `json:"package,omitempty"`
	App     string `json:"app,omitempty"` // app label
	Title   string `json:"title,omitempty"`
	Text    string `json:"text,omitempty"`
}

// Batch is the ingest request body.
type Batch struct {
	Device string `json:"device"`
	Items  []Item `json:"items"`
}

// Result tells the phone what happened to a batch.
type Result struct {
	Stored  int `json:"stored"`
	Skipped int `json:"skipped"` // verification codes, empty or malformed items
}

// MaxItems bounds one batch.
const MaxItems = 500

// Source ids.
const (
	SourceSMS          = "sms"
	SourceNotification = "notification"
)

// Errors returned by Ingest.
var (
	ErrNotRunning = errors.New("设备接入尚未启动")
	ErrTooMany    = fmt.Errorf("一次最多 %d 条", MaxItems)
)

// Receiver owns the two device sources and turns batches into messages.
type Receiver struct {
	cfg Config
	now func() time.Time

	mu   sync.Mutex
	sink connector.Sink
	sms  *connector.Status
	ntf  *connector.Status
	apps map[string]*connector.Status
}

// New creates a receiver.
func New(cfg Config) *Receiver {
	return &Receiver{cfg: cfg, now: time.Now, apps: map[string]*connector.Status{}}
}

// Connectors returns the phone sources to register with the hub.
func (r *Receiver) Connectors() []connector.Connector {
	sources := []connector.Connector{&source{r: r, id: SourceSMS}, &source{r: r, id: SourceNotification}}
	for pkg, name := range r.cfg.IMApps {
		if pkg != "" && name != "" {
			sources = append(sources, &source{r: r, id: connector.ConvID(SourceNotification, pkg), name: name + " · 通知"})
		}
	}
	return sources
}

// source is a passive connector: Run only records the sink and status, data
// arrives through Ingest.
type source struct {
	r    *Receiver
	id   string
	name string
}

func (s *source) ID() string { return s.id }
func (s *source) Platform() string {
	if s.id == SourceSMS {
		return connector.PlatformSMS
	}
	return connector.PlatformNotification
}
func (s *source) Name() string {
	if s.id == SourceSMS {
		return "短信"
	}
	if s.name != "" {
		return s.name
	}
	return "手机通知"
}

func (s *source) Run(ctx context.Context, sink connector.Sink, st *connector.Status) error {
	s.r.mu.Lock()
	s.r.sink = sink
	if s.id == SourceSMS {
		s.r.sms = st
	} else if s.name != "" {
		s.r.apps[s.id] = st
	} else {
		s.r.ntf = st
	}
	s.r.mu.Unlock()
	<-ctx.Done()
	return ctx.Err()
}

// Seen marks device sources healthy when the phone is connected.
func (r *Receiver) Seen() {
	r.mu.Lock()
	statuses := []*connector.Status{r.sms, r.ntf}
	for _, st := range r.apps {
		statuses = append(statuses, st)
	}
	r.mu.Unlock()
	for _, st := range statuses {
		if st != nil {
			st.OK()
		}
	}
}

// Ingest stores a batch. It is idempotent: the same item always maps to the
// same message id.
func (r *Receiver) Ingest(ctx context.Context, b Batch) (Result, error) {
	r.mu.Lock()
	sink := r.sink
	r.mu.Unlock()
	if sink == nil {
		return Result{}, ErrNotRunning
	}
	if len(b.Items) > MaxItems {
		return Result{}, ErrTooMany
	}
	var res Result
	convs := map[string]connector.Conversation{}
	var msgs []connector.Message
	for _, it := range b.Items {
		c, m, ok := r.convert(it)
		if !ok {
			res.Skipped++
			continue
		}
		// The latest title wins, except that a bare address never replaces a
		// name (a contact or 【signature】) seen earlier in the same batch.
		if prev, ok := convs[c.ID]; !ok || c.Title != c.NativeID || prev.Title == prev.NativeID {
			convs[c.ID] = c
		}
		msgs = append(msgs, m)
	}
	for _, c := range convs {
		if err := sink.UpsertConversation(ctx, c); err != nil {
			return Result{}, err
		}
	}
	if len(msgs) > 0 {
		if err := sink.IngestMessages(ctx, msgs); err != nil {
			return Result{}, err
		}
	}
	res.Stored = len(msgs)
	r.Seen()
	return res, nil
}

func (r *Receiver) convert(it Item) (connector.Conversation, connector.Message, bool) {
	// A missing or far-future timestamp is shown as "now", but ids are always
	// derived from the raw value: a retry of the same item must map to the
	// same id even though "now" has moved on.
	at := time.UnixMilli(it.At)
	if it.At <= 0 || at.After(r.now().Add(24*time.Hour)) {
		at = r.now()
	}
	raw := strconv.FormatInt(it.At, 10)
	switch it.Kind {
	case KindSMS:
		body := clip(strings.TrimSpace(it.Body), 8000)
		addr := normalizeAddress(it.Address)
		if body == "" || addr == "" {
			return connector.Conversation{}, connector.Message{}, false
		}
		if !r.cfg.KeepOTP && IsOTP(body) {
			return connector.Conversation{}, connector.Message{}, false
		}
		title := strings.TrimSpace(it.Contact)
		if title == "" {
			if sig := Signature(body); sig != "" {
				title = sig + "（" + addr + "）"
			} else {
				title = addr
			}
		}
		c := connector.Conversation{ID: connector.ConvID(SourceSMS, addr), Source: SourceSMS, Platform: connector.PlatformSMS,
			NativeID: addr, Kind: connector.KindP2P, Title: title}
		m := connector.Message{
			ID:             connector.ConvID(SourceSMS, hash(addr, raw, body)),
			ConversationID: c.ID, Source: SourceSMS, Type: connector.TypeText, Text: body, SentAt: at,
			IsSelf: it.Sent, IsBot: !it.Sent && it.Contact == "" && !IsPersonalNumber(addr),
		}
		if m.IsSelf {
			m.SenderName = "我"
		} else {
			m.SenderID, m.SenderName = addr, title
		}
		return c, m, true
	case KindNotification:
		pkg := strings.TrimSpace(it.Package)
		title := clip(strings.TrimSpace(it.Title), 200)
		text := clip(strings.TrimSpace(it.Text), 8000)
		if pkg == "" || (title == "" && text == "") {
			return connector.Conversation{}, connector.Message{}, false
		}
		if !r.cfg.KeepOTP && IsOTP(title+" "+text) {
			return connector.Conversation{}, connector.Message{}, false
		}
		app := strings.TrimSpace(it.App)
		if app == "" {
			app = pkg
		}
		c := connector.Conversation{ID: connector.ConvID(SourceNotification, pkg), Source: SourceNotification,
			Platform: connector.PlatformNotification, NativeID: pkg, Kind: connector.KindP2P, Title: app}
		// Same app + title + text within the same minute is one notification
		// (apps re-post while updating), as in Persona's Handle Notification.
		minute := strconv.FormatInt(it.At/60000, 10)
		m := connector.Message{
			ID:             connector.ConvID(SourceNotification, hash(pkg, title, text, minute)),
			ConversationID: c.ID, Source: SourceNotification, Type: connector.TypeText,
			SenderID: pkg, SenderName: title, Text: text, SentAt: at, IsBot: true,
		}
		if label := r.cfg.IMApps[pkg]; label != "" {
			// A notification title is a best-effort conversation key. Never merge
			// this unverified identity into a native chat or enable sending to it.
			c.Source = connector.ConvID(SourceNotification, pkg)
			c.NativeID = hash(pkg, title)
			c.ID = connector.ConvID(c.Source, c.NativeID)
			c.Title = label
			if title != "" {
				c.Title = title + " · " + label
			}
			m.Source, m.ConversationID = c.Source, c.ID
			// Retain the notification ID across config changes for retry deduplication.
		}
		if m.Text == "" {
			m.Text = title
		}
		return c, m, true
	}
	return connector.Conversation{}, connector.Message{}, false
}

var (
	otpWord = regexp.MustCompile(`(?i)(验证码|校验码|动态码|动态密码|确认码|激活码|安全码|verification code|security code|one[- ]time (pass)?code|\bOTP\b|\bcode is\b)`)
	// A code word right after a pickup word ("取件验证码", "pickup code is")
	// names a parcel code, not a login code.
	pickupBefore = regexp.MustCompile(`(?i)(取件|取货|提货|取餐|pick-?up|parcel)\s*$`)
	otpDigit     = regexp.MustCompile(`(^|[^0-9])[0-9]{4,8}([^0-9]|$)`)
	sigRe        = regexp.MustCompile(`^\s*[【\[]([^】\]]{1,20})[】\]]|[【\[]([^】\]]{1,20})[】\]]\s*$`)
)

// IsOTP reports whether text looks like a verification-code message.
// Pickup codes (取件码) are kept: they are what the parcel scene needs.
func IsOTP(text string) bool {
	if !otpDigit.MatchString(text) {
		return false
	}
	for _, loc := range otpWord.FindAllStringIndex(text, -1) {
		if !pickupBefore.MatchString(text[max(0, loc[0]-16):loc[0]]) {
			return true
		}
	}
	return false
}

// Signature returns the 【sender】 tag Chinese service SMS carry, if any.
func Signature(body string) string {
	m := sigRe.FindStringSubmatch(body)
	if m == nil {
		return ""
	}
	if m[1] != "" {
		return strings.TrimSpace(m[1])
	}
	return strings.TrimSpace(m[2])
}

// IsPersonalNumber: a mainland mobile number (or a foreign number in +E.164)
// is a person; short codes such as 95588 or 106… are services.
func IsPersonalNumber(addr string) bool {
	d := strings.TrimPrefix(addr, "+86")
	if len(d) == 11 && d[0] == '1' && d[1] >= '3' && d[1] <= '9' && allDigits(d) {
		return true
	}
	return strings.HasPrefix(addr, "+") && !strings.HasPrefix(addr, "+86") && len(addr) >= 9 && allDigits(addr[1:])
}

func normalizeAddress(a string) string {
	a = strings.TrimSpace(a)
	var b strings.Builder
	for i, r := range a {
		switch {
		case r >= '0' && r <= '9':
			b.WriteRune(r)
		case r == '+' && i == 0:
			b.WriteRune(r)
		case r == ' ' || r == '-' || r == '(' || r == ')':
		default:
			return clip(a, 64) // alphanumeric sender ids ("Google", "BANK")
		}
	}
	s := b.String()
	if strings.HasPrefix(s, "0086") {
		s = "+86" + s[4:]
	}
	if len(s) == 13 && strings.HasPrefix(s, "86") && s[2] == '1' {
		s = "+" + s
	}
	// One spelling per mainland mobile number: a reply typed as 138… must land
	// in the same conversation as a message delivered from +86138….
	if len(s) == 11 && s[0] == '1' && s[1] >= '3' && s[1] <= '9' {
		s = "+86" + s
	}
	return s
}

func allDigits(s string) bool {
	if s == "" {
		return false
	}
	for i := 0; i < len(s); i++ {
		if s[i] < '0' || s[i] > '9' {
			return false
		}
	}
	return true
}

func hash(parts ...string) string {
	h := sha1.New()
	for _, p := range parts {
		h.Write([]byte(p))
		h.Write([]byte{0})
	}
	return hex.EncodeToString(h.Sum(nil))[:20]
}

func clip(s string, n int) string {
	if len(s) <= n {
		return s
	}
	for n > 0 && !utf8.RuneStart(s[n]) {
		n--
	}
	return s[:n]
}
