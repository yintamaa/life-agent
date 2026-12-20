package push

import (
	"crypto/rand"
	"sync"
	"time"
)

// Feed fans notifications out to devices that hold a long connection to the
// hub (the Android app), so they do not depend on a vendor push service such
// as FCM, which many Android phones in China do not have.
//
// It keeps a short history so a device that reconnects can ask for what it
// missed (by sequence number, like SSE Last-Event-ID). History is in memory
// only: after a hub restart devices start from the new sequence.
type Feed struct {
	mu      sync.Mutex
	seq     int64
	hist    []Entry
	subs    map[chan Entry]string // ephemeral test target, unique to this open stream
	keep    int
	maxAge  time.Duration
	now     func() time.Time
	started int64 // unix ms the feed was created; lets clients detect a hub restart
}

// Entry is one published notification.
type Entry struct {
	Seq int64        `json:"seq"`
	At  time.Time    `json:"at"`
	N   Notification `json:"notification"`
}

// NewFeed creates an empty feed.
func NewFeed() *Feed {
	now := time.Now
	return &Feed{subs: map[chan Entry]string{}, keep: 200, maxAge: 6 * time.Hour, now: now, started: now().UnixMilli()}
}

// Epoch identifies this feed instance; it changes when the hub restarts.
func (f *Feed) Epoch() int64 { return f.started }

// Publish records n and delivers it to every subscriber. A subscriber that
// cannot keep up is dropped (its channel is closed); it reconnects and
// replays from history.
func (f *Feed) Publish(n Notification) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.seq++
	e := Entry{Seq: f.seq, At: f.now(), N: n}
	f.hist = append(f.hist, e)
	if len(f.hist) > f.keep {
		f.hist = append([]Entry(nil), f.hist[len(f.hist)-f.keep:]...)
	}
	for ch := range f.subs {
		select {
		case ch <- e:
		default:
			delete(f.subs, ch)
			close(ch)
		}
	}
}

// Subscribe returns entries after `after` that are still in history, and a
// channel for new ones. Call cancel when done.
func (f *Feed) Subscribe(after int64) (missed []Entry, ch <-chan Entry, cancel func()) {
	missed, ch, _, cancel = f.SubscribeDevice(after)
	return
}

// SubscribeDevice also returns a target that expires when the stream closes.
// It is independent of the user's identity and of any saved pairing secret.
func (f *Feed) SubscribeDevice(after int64) (missed []Entry, ch <-chan Entry, target string, cancel func()) {
	target = rand.Text()
	f.mu.Lock()
	defer f.mu.Unlock()
	cutoff := f.now().Add(-f.maxAge)
	for _, e := range f.hist {
		if e.Seq > after && e.At.After(cutoff) {
			missed = append(missed, e)
		}
	}
	c := make(chan Entry, 32)
	f.subs[c] = target
	return missed, c, target, func() {
		f.mu.Lock()
		defer f.mu.Unlock()
		if _, ok := f.subs[c]; ok {
			delete(f.subs, c)
			close(c)
		}
	}
}

// TestDevice queues a single test without updating the replay cursor, saving
// a history entry, or dropping real approvals to make room. No broadcast
// fallback is safe when the target is stale or its queue is full.
func (f *Feed) TestDevice(target string, n Notification) bool {
	f.mu.Lock()
	defer f.mu.Unlock()
	for ch, current := range f.subs {
		if target != current || target == "" {
			continue
		}
		select {
		case ch <- Entry{At: f.now(), N: n}:
			return true
		default:
			return false
		}
	}
	return false
}

// Seq is the latest published sequence number.
func (f *Feed) Seq() int64 {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.seq
}

// Subscribers is the number of connected devices.
func (f *Feed) Subscribers() int {
	f.mu.Lock()
	defer f.mu.Unlock()
	return len(f.subs)
}
