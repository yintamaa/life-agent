package scheduler

import "time"

func NextDeadline(due, now time.Time, interval time.Duration) time.Time {
	if due.After(now) {
		return due
	}
	if interval <= 0 {
		panic("scheduler: interval must be positive")
	}
	return now.Add(interval - now.Sub(due)%interval)
}

type Decision int

const (
	Start Decision = iota
	Skip
	Pause
)

func AfterRun(state string) Decision {
	switch state {
	case "done":
		return Start
	case "failed", "cancelled":
		return Pause
	default:
		return Skip
	}
}
