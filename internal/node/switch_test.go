package node

import (
	"errors"
	"testing"
)

func TestPauseForHubChange(t *testing.T) {
	n := &Node{sessions: map[string]*session{"running": {}}, pending: map[string]chan hookResponse{"approval": make(chan hookResponse)}}
	commits := 0
	commit := func() error { commits++; return nil }
	blocked := func() {
		t.Helper()
		if n.PauseForHubChange(commit) == nil || n.paused || commits != 0 {
			t.Fatal("busy switch committed or interrupted original work")
		}
	}
	blocked()
	delete(n.sessions, "running")
	blocked()
	delete(n.pending, "approval")
	n.outside.acting.Lock()
	blocked()
	n.outside.acting.Unlock()
	n.outside.rejoining = 1
	blocked()
	n.outside.rejoining = 0
	failure := errors.New("write failed")
	if err := n.PauseForHubChange(func() error { return failure }); !errors.Is(err, failure) || n.paused {
		t.Fatal("failed write interrupted original node")
	}
	if err := n.PauseForHubChange(commit); err != nil || !n.paused || commits != 1 {
		t.Fatal(err, commits, n.paused)
	}
	n.ResumeLocal()
	if n.paused {
		t.Fatal("could not restore local node")
	}
}

func TestRetireKeepsClientUntilCommit(t *testing.T) {
	c := &Client{node: &Node{}}
	c.gate.RLock()
	if c.Retire(func() error { t.Fatal("race with in-flight RPC"); return nil }) == nil {
		t.Fatal("retired busy client")
	}
	c.gate.RUnlock()
	if c.Retire(func() error { return errors.New("write failed") }) == nil || c.retired || c.node.paused {
		t.Fatal("original client lost")
	}
	if err := c.Retire(func() error { return nil }); err != nil || !c.retired || !c.node.paused {
		t.Fatal("failed to retire old client", err)
	}
}
