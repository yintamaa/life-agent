package persona

import (
	"context"
	"encoding/json"
	"errors"
	"sync/atomic"
	"testing"
	"time"
)

func TestRoutes(t *testing.T) {
	for _, tc := range []struct {
		channel, action string
		active          bool
		want            Route
	}{
		{"app-server", "send", false, Start}, {"app-server", "send", true, Steer},
		{"app-server", "queue", true, Queue}, {"app-server", "queue", false, ""},
		{"app-server", "interrupt", true, Interrupt}, {"app-server", "owner", true, ""},
		{"peer", "owner", false, Owner}, {"peer", "send", true, Peer}, {"peer", "queue", true, ""},
		{"peer", "abort", true, Abort}, {"peer", "abort", false, ""}, {"peer", "interrupt", true, Peer},
	} {
		if got, err := Resolve(tc.channel, tc.action, tc.active); got != tc.want || (err != nil) != (tc.want == "") {
			t.Errorf("%+v: %s %v", tc, got, err)
		}
	}
}

func TestLoadedShared(t *testing.T) {
	var inv Inventory
	var queries atomic.Int32
	started, release := make(chan struct{}), make(chan struct{})
	call := func(ctx context.Context, m string, p any, out any) error {
		if m != "thread/loaded/list" {
			return errors.New(m)
		}
		if queries.Add(1) == 1 {
			close(started)
		}
		select {
		case <-release:
		case <-ctx.Done():
			return ctx.Err()
		}
		if p.(map[string]any)["cursor"] == "next" {
			return json.Unmarshal([]byte(`{"data":["second"]}`), out)
		}
		return json.Unmarshal([]byte(`{"data":["first"],"nextCursor":"next"}`), out)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	result := make(chan error, 1)
	go func() { result <- inv.Check(ctx, call, "second") }()
	<-started
	// An independent waiter cannot cancel the shared query.
	early, stop := context.WithCancel(ctx)
	stop()
	if !errors.Is(inv.Check(early, call, "first"), context.Canceled) {
		t.Fatal("ignored canceled waiter")
	}
	close(release)
	if err := <-result; err != nil || queries.Load() != 2 {
		t.Fatal(err, queries.Load())
	}
	if inv.Check(ctx, call, "missing") == nil || queries.Load() != 4 {
		t.Fatal("stale inventory")
	}
	cycle := func(_ context.Context, _ string, _ any, out any) error {
		return json.Unmarshal([]byte(`{"nextCursor":"loop"}`), out)
	}
	if err := inv.Check(ctx, cycle, "missing"); err == nil || errors.Is(err, context.DeadlineExceeded) {
		t.Fatal("did not terminate on cursor cycle", err)
	}
}

func TestBackoff(t *testing.T) {
	var r Retry
	now := time.Now()
	for _, seconds := range []int{30, 60, 120, 240, 300, 300} {
		r.Failed(now)
		base := time.Second * time.Duration(seconds)
		if wait := r.Next.Sub(now); wait < base || wait > base+base/4 {
			t.Fatal(wait)
		}
	}
}
