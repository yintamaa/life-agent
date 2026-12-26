package priority

import "maps"

// Ref identifies the exact version the user checked before asking for help.
// The chat and personal lists can contain equal IDs.
type Ref struct {
	ID       string `json:"id"`
	Revision int64  `json:"revision"`
	Personal bool   `json:"personal,omitempty"`
}

// Receipt points to one request and its answer, never the latest answer in
// the conversation. A reply does not complete the source item.
type Receipt struct {
	Task     string `json:"task"`
	Request  int64  `json:"request"`
	Reply    int64  `json:"reply,omitempty"`
	Revision int64  `json:"revision"`
	State    string `json:"state"`
}

// Queue is sparse, indexed by position in the host's pending input list.
// Preserve the previous value so an unsuccessful dispatch can be rolled back.
type Queue struct {
	Pending map[int]Ref `json:"pending,omitempty"`
	Active  *Ref        `json:"active,omitempty"`
}

func (q Queue) IsZero() bool { return q.Active == nil && len(q.Pending) == 0 }

func (q Queue) Add(index int, from Ref) Queue {
	q.Pending = maps.Clone(q.Pending)
	if q.Pending == nil {
		q.Pending = make(map[int]Ref)
	}
	q.Pending[index] = from
	return q
}

// Batch keeps other questions, supervision and task actions out of the
// draft. The host can shorten, but never expand, a model-compatible batch.
func (q Queue) Batch(size int, supervision bool) int {
	for i := 0; i < size; i++ {
		if _, ok := q.Pending[i]; ok {
			if i == 0 && !supervision {
				return 1
			}
			return i
		}
	}
	return size
}

func (q Queue) Take(n int) Queue {
	if n == 0 || len(q.Pending) == 0 {
		return q
	}
	var next Queue
	if ref, ok := q.Pending[0]; ok {
		next.Active = &ref
	}
	for i, ref := range q.Pending {
		if i >= n {
			if next.Pending == nil {
				next.Pending = make(map[int]Ref)
			}
			next.Pending[i-n] = ref
		}
	}
	return next
}

// Finish removes the active association, or restores the exact positions
// when the host puts a failed batch at the head of its inbox.
func (q Queue) Finish(retrySize int) Queue {
	if retrySize > 0 && !q.IsZero() {
		pending := make(map[int]Ref, len(q.Pending)+1)
		for i, ref := range q.Pending {
			pending[i+retrySize] = ref
		}
		if q.Active != nil {
			pending[0] = *q.Active
		}
		q.Pending = pending
	}
	q.Active = nil
	return q
}
