package scheduler

import (
	"context"
	"testing"
	"time"
)

func TestReservationOrder(t *testing.T) {
	pool := NewPool(1)
	first, immediate := pool.Reserve()
	second, secondNow := pool.Reserve()
	cancelled, _ := pool.Reserve()
	last, lastNow := pool.Reserve()
	if !immediate || secondNow || lastNow {
		t.Fatal("unexpected admission")
	}
	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	if cancelled.Wait(ctx) != context.Canceled {
		t.Fatal("queued cancellation ignored")
	}
	first.Release()
	first.Release()
	select {
	case <-last.ready:
		t.Fatal("reservation overtook second")
	default:
	}
	deadline, stop := context.WithTimeout(t.Context(), time.Second)
	defer stop()
	if err := second.Wait(deadline); err != nil {
		t.Fatal(err)
	}
	second.Release()
	if err := last.Wait(deadline); err != nil {
		t.Fatal(err)
	}
	last.Release()
}

func TestCancellationDuringTransfer(t *testing.T) {
	pool := NewPool(1)
	for range 100 {
		first, immediate := pool.Reserve()
		next, admitted := pool.Reserve()
		if !immediate || admitted {
			t.Fatal("capacity leaked")
		}
		ctx, cancel := context.WithCancel(t.Context())
		cancel()
		done := make(chan struct{})
		go func() {
			first.Release()
			close(done)
		}()
		if next.Wait(ctx) != context.Canceled {
			t.Fatal("cancelled work admitted")
		}
		<-done
	}
}

func TestUnlimitedAndCadence(t *testing.T) {
	pool := NewPool(0)
	for range 5 {
		ticket, immediate := pool.Reserve()
		if !immediate {
			t.Fatal("unlimited pool queued work")
		}
		defer ticket.Release()
	}
	due := time.Unix(100, 0)
	for _, elapsed := range []time.Duration{0, time.Second, 5 * time.Minute, 24*time.Hour + time.Second} {
		now := due.Add(elapsed)
		next := NextDeadline(due, now, 5*time.Minute)
		if !next.After(now) || next.Sub(now) > 5*time.Minute || next.Sub(due)%(5*time.Minute) != 0 {
			t.Fatal(next)
		}
	}
	if AfterRun("done") != Start || AfterRun("cancelled") != Pause || AfterRun("failed") != Pause || AfterRun("waiting") != Skip || AfterRun("unknown") != Skip {
		t.Fatal("wrong schedule decision")
	}
}
