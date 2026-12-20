package api

import (
	"bufio"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/yintamaa/life-agent/internal/connector/device"
	"github.com/yintamaa/life-agent/internal/push"
	connector "github.com/yintamaa/life-agent/pkg/channel"
)

func TestDeviceIngest(t *testing.T) {
	srv, st, _ := setup(t)
	h := srv.Handler()
	if w := do(h, "POST", "/api/device/ingest", `{"items":[]}`, nil); w.Code != http.StatusServiceUnavailable {
		t.Fatalf("disabled: %d", w.Code)
	}

	srv.Device = device.New(device.Config{})
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	for _, c := range srv.Device.Connectors() {
		srv.Statuses[c.ID()] = connector.NewStatus(c, nil)
		go c.Run(ctx, st, srv.Statuses[c.ID()])
	}
	body := `{"device":"phone","items":[{"kind":"sms","at":` + strconv.FormatInt(time.Now().UnixMilli(), 10) +
		`,"address":"95588","body":"【工商银行】您尾号1234卡支出100元"}]}`
	var w *httptest.ResponseRecorder
	for i := 0; i < 200; i++ { // the sources attach asynchronously
		if w = do(h, "POST", "/api/device/ingest", body, nil); w.Code != http.StatusServiceUnavailable {
			break
		}
		time.Sleep(5 * time.Millisecond)
	}
	if w.Code != 200 || !strings.Contains(w.Body.String(), `"stored":1`) {
		t.Fatalf("ingest: %d %s", w.Code, w.Body.String())
	}
	if w := do(h, "GET", "/api/conversations?q=", "", nil); !strings.Contains(w.Body.String(), "工商银行（95588）") {
		t.Fatalf("conversation not listed: %s", w.Body.String())
	}
	if got := srv.Statuses[device.SourceSMS].Snapshot().State; got != "ok" {
		t.Fatalf("sms source state = %s", got)
	}
	if w := do(h, "POST", "/api/device/ingest", `not json`, nil); w.Code != 400 || !strings.Contains(w.Body.String(), `"reject":true`) {
		t.Fatalf("bad json: %d %s", w.Code, w.Body.String())
	}
	big := `{"items":[{"kind":"sms","address":"1","body":"` + strings.Repeat("x", 5<<20) + `"}]}`
	if w := do(h, "POST", "/api/device/ingest", big, nil); w.Code != http.StatusRequestEntityTooLarge {
		t.Fatalf("oversized body: %d, want 413", w.Code)
	}
}

func TestTokenCookie(t *testing.T) {
	a := NewAuthenticator(AuthConfig{Tokens: []string{"s3cret"}})
	r := httptest.NewRequest("GET", "/api/whoami", nil)
	r.RemoteAddr = "100.64.0.9:1234" // not loopback
	if _, status, _ := a.Authorize(r); status != http.StatusUnauthorized {
		t.Fatalf("no token: %d", status)
	}
	r.AddCookie(&http.Cookie{Name: TokenCookie, Value: "s3cret"})
	if u, status, _ := a.Authorize(r); status != 0 || u != "token" {
		t.Fatalf("cookie: %q %d", u, status)
	}
	r2 := httptest.NewRequest("GET", "/api/whoami", nil)
	r2.RemoteAddr = "100.64.0.9:1234"
	r2.AddCookie(&http.Cookie{Name: TokenCookie, Value: "wrong"})
	if _, status, _ := a.Authorize(r2); status != http.StatusUnauthorized {
		t.Fatalf("wrong cookie: %d", status)
	}
}

type sseEvent struct{ id, name, data string }

func readEvents(t *testing.T, sc *bufio.Scanner, n int) []sseEvent {
	t.Helper()
	var out []sseEvent
	var cur sseEvent
	for len(out) < n && sc.Scan() {
		line := sc.Text()
		switch {
		case line == "":
			if cur.name != "" {
				out = append(out, cur)
			}
			cur = sseEvent{}
		case strings.HasPrefix(line, "id: "):
			cur.id = strings.TrimPrefix(line, "id: ")
		case strings.HasPrefix(line, "event: "):
			cur.name = strings.TrimPrefix(line, "event: ")
		case strings.HasPrefix(line, "data: "):
			cur.data = strings.TrimPrefix(line, "data: ")
		}
	}
	if len(out) < n {
		t.Fatalf("got %d events, want %d (err %v)", len(out), n, sc.Err())
	}
	return out
}

func openStream(t *testing.T, url, last string) (*bufio.Scanner, func()) {
	t.Helper()
	req, _ := http.NewRequest("GET", url+"/api/device/stream", nil)
	if last != "" {
		req.Header.Set("Last-Event-ID", last)
	}
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	if resp.StatusCode != 200 {
		t.Fatalf("stream status %d", resp.StatusCode)
	}
	return bufio.NewScanner(resp.Body), func() { resp.Body.Close() }
}

func TestDeviceStream(t *testing.T) {
	srv, _, _ := setup(t)
	srv.Feed = push.NewFeed()
	ts := httptest.NewServer(srv.Handler())
	defer ts.Close()
	epoch := strconv.FormatInt(srv.Feed.Epoch(), 10)

	srv.Feed.Publish(push.Notification{Title: "old"})

	// Fresh client: no replay of old notifications, only the hello.
	sc, closeA := openStream(t, ts.URL, "")
	hello := readEvents(t, sc, 1)[0]
	if hello.name != "hello" || hello.id != epoch+"-1" {
		t.Fatalf("hello = %+v", hello)
	}
	srv.Feed.Publish(push.Notification{Title: "需要审批 · x", Kind: "approval", Data: map[string]string{"approval_id": "a1"}})
	ev := readEvents(t, sc, 1)[0]
	var n push.Notification
	if err := json.Unmarshal([]byte(ev.data), &n); err != nil {
		t.Fatal(err)
	}
	if ev.name != "notify" || ev.id != epoch+"-2" || n.Kind != "approval" || n.Data["approval_id"] != "a1" {
		t.Fatalf("event = %+v %+v", ev, n)
	}
	closeA()

	// Reconnect from seq 1: replays seq 2.
	srv.Feed.Publish(push.Notification{Title: "third"})
	sc, closeB := openStream(t, ts.URL, epoch+"-1")
	evs := readEvents(t, sc, 3)
	closeB()
	if evs[1].id != epoch+"-2" || evs[2].id != epoch+"-3" {
		t.Fatalf("replay = %+v", evs)
	}

	// Different epoch (hub restarted): replay everything still in history.
	sc, closeC := openStream(t, ts.URL, "1-99")
	evs = readEvents(t, sc, 4)
	closeC()
	if evs[1].id != epoch+"-1" {
		t.Fatalf("restart replay = %+v", evs)
	}
}

func TestPushTestReachesStream(t *testing.T) {
	srv, _, _ := setup(t)
	h := srv.Handler()
	if w := do(h, "POST", "/api/push/test", "", nil); w.Code != http.StatusServiceUnavailable {
		t.Fatalf("no push: %d", w.Code)
	}
	srv.Feed = push.NewFeed()
	_, ch, cancel := srv.Feed.Subscribe(0)
	defer cancel()
	w := do(h, "POST", "/api/push/test", "", nil)
	if w.Code != 200 || !strings.Contains(w.Body.String(), `"stream":1`) {
		t.Fatalf("test push: %d %s", w.Code, w.Body.String())
	}
	if e := <-ch; e.N.Kind != "test" {
		t.Fatalf("entry = %+v", e)
	}
}

func TestDeviceTestTargetsOnlyCurrentStream(t *testing.T) {
	srv, _, _ := setup(t)
	h := srv.Handler()
	const path = "/api/device/test"
	if w := do(h, "POST", path, "{}", nil); w.Code != 503 {
		t.Fatalf("disabled: %d", w.Code)
	}
	srv.Feed = push.NewFeed()
	for body, status := range map[string]int{"{}": 400, "invalid": 400, `{"target":"stale"}`: 409} {
		if w := do(h, "POST", path, body, nil); w.Code != status {
			t.Fatalf("bad target %q: %d", body, w.Code)
		}
	}
	ts := httptest.NewServer(h)
	defer ts.Close()
	srv.Feed.Publish(push.Notification{Kind: "past"})
	sc, closeA := openStream(t, ts.URL, "")
	defer closeA()
	_, other, cancel := srv.Feed.Subscribe(0)
	defer cancel()
	hello := readEvents(t, sc, 1)[0]
	var data map[string]string
	if json.Unmarshal([]byte(hello.data), &data) != nil || data["test_target"] == "" {
		t.Fatal("no target in hello")
	}
	body, _ := json.Marshal(map[string]string{"target": data["test_target"]})
	w := do(h, "POST", path, string(body), nil)
	var ack map[string]string
	if w.Code != 200 || json.Unmarshal(w.Body.Bytes(), &ack) != nil || ack["test_id"] == "" {
		t.Fatalf("request failed: %d", w.Code)
	}
	if len(other) != 0 || srv.Feed.Seq() != 1 {
		t.Fatal("test reached another device or modified history")
	}
	srv.Feed.Publish(push.Notification{Kind: "approval"})
	events := readEvents(t, sc, 2)
	var test push.Notification
	if events[0].id != "" || events[0].name != "notify" || json.Unmarshal([]byte(events[0].data), &test) != nil ||
		test.Kind != "test" || test.Data["test_id"] != ack["test_id"] || test.URL != "#/today" ||
		!strings.HasSuffix(events[1].id, "-2") {
		t.Fatal("wrong notification, receipt or replay cursor")
	}
}
