package push

import (
	"testing"
	"time"
)

func TestFeedReplayAndLive(t *testing.T) {
	f := NewFeed()
	f.Publish(Notification{Title: "1"})
	f.Publish(Notification{Title: "2"})

	missed, ch, cancel := f.Subscribe(1)
	defer cancel()
	if len(missed) != 1 || missed[0].N.Title != "2" || missed[0].Seq != 2 {
		t.Fatalf("missed = %+v", missed)
	}
	f.Publish(Notification{Title: "3"})
	select {
	case e := <-ch:
		if e.Seq != 3 || e.N.Title != "3" {
			t.Fatalf("live = %+v", e)
		}
	case <-time.After(time.Second):
		t.Fatal("no live entry")
	}
	if f.Subscribers() != 1 {
		t.Fatalf("subscribers = %d", f.Subscribers())
	}
	cancel()
	cancel() // idempotent
	if f.Subscribers() != 0 {
		t.Fatalf("subscribers after cancel = %d", f.Subscribers())
	}
}

func TestFeedHistoryBounds(t *testing.T) {
	f := NewFeed()
	f.keep = 3
	now := time.Now()
	f.now = func() time.Time { return now }
	for i := 0; i < 5; i++ {
		f.Publish(Notification{})
	}
	missed, _, cancel := f.Subscribe(0)
	cancel()
	if len(missed) != 3 || missed[0].Seq != 3 {
		t.Fatalf("missed = %+v", missed)
	}
	// Entries older than maxAge are not replayed.
	f.now = func() time.Time { return now.Add(7 * time.Hour) }
	missed, _, cancel = f.Subscribe(0)
	cancel()
	if len(missed) != 0 {
		t.Fatalf("stale entries replayed: %d", len(missed))
	}
}

func TestFeedDropsSlowSubscriber(t *testing.T) {
	f := NewFeed()
	_, ch, cancel := f.Subscribe(0)
	defer cancel()
	for i := 0; i < 40; i++ { // buffer is 32
		f.Publish(Notification{})
	}
	n := 0
	for range ch { // closed after the overflow
		n++
	}
	if n != 32 || f.Subscribers() != 0 {
		t.Fatalf("received %d, subscribers %d", n, f.Subscribers())
	}
}
