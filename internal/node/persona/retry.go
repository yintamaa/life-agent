// Adapted from nwverse/persona server/internal/node/codex_daemon.go
// at adb7866e8a. See LICENSE.
package persona

import (
	"math/rand/v2"
	"time"
)

const JoinConcurrency = 4

// Retry is owned by the scanner under its own mutex. A new subscription
// starts with zero failures. Observe the live inventory on every retry.
type Retry struct {
	Fails int
	Next  time.Time
}

func (r *Retry) Failed(now time.Time) {
	r.Fails++
	shift := min(max(r.Fails-1, 0), 4)
	wait := min((30*time.Second)<<shift, 5*time.Minute)
	r.Next = now.Add(wait + time.Duration(rand.Int64N(int64(wait/4)+1)))
}
