//go:build darwin || linux

package node

import (
	"bytes"
	"context"
	"encoding/json"
	"net"
	"net/http"
	"os"
	"testing"
	"time"
)

func TestOutsideOwnerDelivery(t *testing.T) {
	dir, err := os.MkdirTemp("/tmp", "la-owner-")
	if err != nil {
		t.Fatal(err)
	}
	defer os.RemoveAll(dir)
	ctx, cancel := context.WithTimeout(context.Background(), 4*time.Second)
	defer cancel()
	wake := make(chan struct{}, 1)
	j := &joinedSession{pid: os.Getpid(), wake: func() {
		select {
		case wake <- struct{}{}:
		default:
		}
	}}
	if err := j.listenClaude(dir, sidIdle); err != nil {
		t.Fatal(err)
	}
	defer j.stop()
	client := http.Client{Timeout: 3 * time.Second, Transport: &http.Transport{DialContext: func(ctx context.Context, _, _ string) (net.Conn, error) {
		return new(net.Dialer).DialContext(ctx, "unix", approvalPath(dir, sidIdle))
	}}}
	post := func(path string, req any, status int, reply any) {
		b, _ := json.Marshal(req)
		res, err := client.Post("http://local/owner/"+path, "application/json", bytes.NewReader(b))
		if err != nil {
			t.Error(err)
			return
		}
		defer res.Body.Close()
		if res.StatusCode != status {
			t.Error(res.StatusCode)
		}
		if reply != nil {
			if e := json.NewDecoder(res.Body).Decode(reply); e != nil {
				t.Error(e)
			}
		}
	}
	if j.submitOwner(ctx, sidIdle, "early", "") == nil {
		t.Fatal("no plugin")
	}
	post("poll", map[string]string{"session": "other"}, 403, nil)
	received := make(chan ownerDelivery, 1)
	go func() {
		var m ownerDelivery
		post("poll", map[string]string{"session": sidIdle}, 200, &m)
		received <- m
	}()
	select {
	case <-wake:
	case <-ctx.Done():
		t.Fatal("poll timeout")
	}
	if j.submitOwner(ctx, sidIdle, " /quit", "") == nil {
		t.Fatal("slash submitted")
	}
	ack := make(chan error, 1)
	go func() { ack <- j.submitOwner(ctx, sidIdle, "my text", "") }()
	m := <-received
	if m.Text != "my text" || m.Session != sidIdle || m.ID == "" {
		t.Fatal(m)
	}
	post("ack", map[string]any{"session": sidIdle, "id": "wrong", "accepted": true}, 409, nil)
	req := map[string]any{"session": sidIdle, "id": m.ID, "accepted": true}
	post("ack", req, 204, nil)
	if err := <-ack; err != nil {
		t.Fatal(err)
	}
	post("ack", req, 409, nil)
	go func() {
		var m ownerDelivery
		post("poll", map[string]string{"session": sidIdle, "turn": "t2"}, 200, &m)
		received <- m
	}()
	select {
	case <-wake:
	case <-ctx.Done():
		t.Fatal("no active turn")
	}
	if j.submitOwner(ctx, sidIdle, "", "t1") == nil {
		t.Fatal("accepted stale interrupt")
	}
	go func() { ack <- j.submitOwner(ctx, sidIdle, "", "t2") }()
	m = <-received
	if m.Text != "" || m.Turn != "t2" {
		t.Fatal("abort became text", m)
	}
	post("ack", map[string]any{"session": sidIdle, "id": m.ID, "accepted": true}, 204, nil)
	if err := <-ack; err != nil {
		t.Fatal(err)
	}

}
