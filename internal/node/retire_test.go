package node

import (
	"errors"
	"testing"
)

func TestRetireGuards(t *testing.T) {
	n := &Node{sessions: map[string]*session{"test": {}}, pending: map[string]chan hookResponse{}}
	c := &Client{node: n}
	ok := func() error { return nil }
	if c.Retire(ok) == nil {
		t.Fatal("running session")
	}
	delete(n.sessions, "test")
	n.pending["approval"] = make(chan hookResponse)
	if c.Retire(ok) == nil {
		t.Fatal("pending approval")
	}
	delete(n.pending, "approval")
	c.gate.RLock()
	if c.Retire(ok) == nil {
		t.Fatal("in-flight rpc")
	}
	c.gate.RUnlock()
	if c.Retire(func() error { return errors.New("disk full") }) == nil || c.retired {
		t.Fatal("failed commit")
	}
	if err := c.Retire(ok); err != nil || !c.retired {
		t.Fatal(err)
	}
}
