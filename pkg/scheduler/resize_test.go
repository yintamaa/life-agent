package scheduler

import (
	"context"
	"testing"
)

func TestResizeWithWaiters(t *testing.T) {
	p := NewPool(2)
	a, _ := p.Reserve()
	b, _ := p.Reserve()
	c, now := p.Reserve()
	if now {
		t.Fatal("third ticket started")
	}
	p.Resize(1)
	b.Release()
	select {
	case <-c.ready:
		t.Fatal("shrink admitted a waiter")
	default:
	}
	d, _ := p.Reserve()
	e, _ := p.Reserve()
	d.Release()
	if d.Wait(t.Context()) != context.Canceled {
		t.Fatal("canceled waiter resurrected")
	}
	p.Resize(2)
	if c.Wait(t.Context()) != nil {
		t.Fatal("lost first waiter")
	}
	select {
	case <-e.ready:
		t.Fatal("exceeded cap")
	default:
	}
	f, _ := p.Reserve()
	p.Resize(0)
	for _, ticket := range []*Ticket{a, c, e, f} {
		if err := ticket.Wait(t.Context()); err != nil {
			t.Fatal(err)
		}
		ticket.Release()
	}
	if p.active != 0 || p.queue.Len() != 0 {
		t.Fatal("leaked slots")
	}
}
