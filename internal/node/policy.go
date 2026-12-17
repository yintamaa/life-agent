package node

import "github.com/yintamaa/life-agent/pkg/approval"

type Policy = approval.Policy

const (
	Allow = approval.Allow
	Deny  = approval.Deny
	Ask   = approval.Ask
)
