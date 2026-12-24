package scheduler

import (
	"container/list"
	"context"
	"sync"
)

type Pool struct {
	mu     sync.Mutex
	limit  int
	active int
	queue  list.List
}

type Ticket struct {
	pool     *Pool
	ready    chan struct{}
	waiting  *list.Element
	released bool
}

func NewPool(limit int) *Pool {
	if limit < 0 {
		panic("scheduler: negative concurrency limit")
	}
	return &Pool{limit: limit}
}

func (pool *Pool) Reserve() (*Ticket, bool) {
	pool.mu.Lock()
	defer pool.mu.Unlock()
	ticket := &Ticket{pool: pool, ready: make(chan struct{})}
	if pool.limit == 0 || pool.active < pool.limit {
		pool.active++
		close(ticket.ready)
		return ticket, true
	}
	ticket.waiting = pool.queue.PushBack(ticket)
	return ticket, false
}

func (ticket *Ticket) Wait(ctx context.Context) error {
	select {
	case <-ctx.Done():
		ticket.Release()
		return ctx.Err()
	case <-ticket.ready:
		if err := ctx.Err(); err != nil {
			ticket.Release()
			return err
		}
		pool := ticket.pool
		pool.mu.Lock()
		defer pool.mu.Unlock()
		if ticket.released {
			return context.Canceled
		}
		return nil
	}
}

func (ticket *Ticket) Release() {
	pool := ticket.pool
	pool.mu.Lock()
	defer pool.mu.Unlock()
	if ticket.released {
		return
	}
	ticket.released = true
	if ticket.waiting != nil {
		pool.queue.Remove(ticket.waiting)
		ticket.waiting = nil
		close(ticket.ready)
		return
	}
	pool.active--
	pool.dispatch()
}

// Resize does not preempt holders. A smaller limit blocks new starts until
// enough tickets have been returned. Zero releases all waiting tickets.
func (pool *Pool) Resize(limit int) {
	if limit < 0 {
		panic("scheduler: negative concurrency limit")
	}
	pool.mu.Lock()
	defer pool.mu.Unlock()
	pool.limit = limit
	pool.dispatch()
}

func (pool *Pool) dispatch() {
	for pool.queue.Len() > 0 && (pool.limit == 0 || pool.active < pool.limit) {
		front := pool.queue.Front()
		next := pool.queue.Remove(front).(*Ticket)
		next.waiting = nil
		pool.active++
		close(next.ready)
	}
}
