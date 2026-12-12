package api

import (
	"context"
	"encoding/json"
	"net/http"
	"net/url"
	"sync"
	"testing"
	"time"

	"github.com/yintamaa/life-agent/internal/connector"
	"github.com/yintamaa/life-agent/internal/connector/device"
	"github.com/yintamaa/life-agent/internal/model"
	"github.com/yintamaa/life-agent/internal/store"
	"github.com/yintamaa/life-agent/internal/work"
)

// Even the same room label, text and timestamp on two IM apps must not let
// an unrelated source inherit a rule, read marker or permission to reply.
func TestMultiIMSameTitleAndWorkflow(t *testing.T) {
	srv, db, fc := setup(t)
	srv.Work = work.New(db)
	srv.Work.Presets = []work.Preset{{Name: "review", Node: "offline", Workspace: "repo", Runtime: "claude-code"}}
	srv.Device = device.New(device.Config{IMApps: map[string]string{"test.one": "Chat", "test.two": "Chat"}})
	ctx, cancel := context.WithCancel(t.Context())
	var wg sync.WaitGroup
	defer func() { cancel(); wg.Wait() }()
	for _, c := range srv.Device.Connectors() {
		st := connector.NewStatus(c, nil)
		srv.Statuses[c.ID()] = st
		srv.Connectors[c.ID()] = c
		wg.Go(func() { _ = c.Run(ctx, db, st) })
	}
	h := srv.Handler()
	read := func(path string, result any) {
		t.Helper()
		w := do(h, "GET", "/api/"+path, "", nil)
		if w.Code != http.StatusOK {
			t.Fatal(path, w.Code, w.Body)
		}
		if err := json.Unmarshal(w.Body.Bytes(), result); err != nil {
			t.Fatal(err)
		}
	}
	ingest := func(text string, at int64) {
		t.Helper()
		var items []device.Item
		for _, pkg := range []string{"test.one", "test.two"} {
			items = append(items, device.Item{Kind: device.KindNotification, Package: pkg, App: "Chat", Title: "room", At: at, Text: text})
		}
		body, _ := json.Marshal(device.Batch{Items: items})
		until := time.Now().Add(time.Second)
		for {
			w := do(h, "POST", "/api/device/ingest", string(body), map[string]string{"Content-Type": "application/json"})
			if w.Code == http.StatusServiceUnavailable && time.Now().Before(until) {
				time.Sleep(time.Millisecond)
				continue
			}
			if w.Code != http.StatusOK {
				t.Fatal(w.Code, w.Body)
			}
			return
		}
	}
	ingest("initial", time.Now().UnixMilli())
	var rows []store.ConversationRow
	read("conversations?source=notification%3Atest.one&source=notification%3Atest.two", &rows)
	if len(rows) != 2 || rows[0].Title != rows[1].Title || rows[0].ID == rows[1].ID || rows[0].Source == rows[1].Source || rows[0].CanSend || rows[1].CanSend {
		t.Fatal(rows)
	}
	flow, err := srv.Work.SaveTemplate(ctx, "", store.TemplateSpec{Kind: store.Workflow, Name: "triage", Steps: []store.Step{{Agent: "review", Instruction: "review"}}})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := db.AddMessageRule(ctx, store.MessageRuleSpec{TemplateID: flow.ID, ConversationID: rows[0].ID, Keyword: "fixture", IncludeBots: true}); err != nil {
		t.Fatal(err)
	}
	time.Sleep(2 * time.Millisecond)
	stamp := time.Now().UnixMilli()
	ingest("fixture", stamp)
	ingest("fixture", stamp)
	ingest("fixture verification code 123456", stamp)
	var pending map[string]int
	read("workflow-inbox", &pending)
	if len(pending) != 1 || pending[rows[0].ID] != 1 {
		t.Fatal(pending)
	}
	var hits []model.Message
	read("search?q=fixture", &hits)
	if len(hits) != 2 || hits[0].ConversationID == hits[1].ConversationID {
		t.Fatal(hits)
	}
	for i, row := range rows {
		path := "conversations/" + url.PathEscape(row.ID)
		var msgs []model.Message
		read(path+"/messages", &msgs)
		if len(msgs) != 2 || msgs[1].Text != "fixture" {
			t.Fatal(msgs)
		}
		read(path+"/messages?before_id="+url.QueryEscape(msgs[1].ID), &msgs)
		if len(msgs) != 1 || msgs[0].Text != "initial" {
			t.Fatal(msgs)
		}
		var runs []store.WorkflowRun
		read("workflow-runs?conversation_id="+url.QueryEscape(row.ID), &runs)
		if len(runs) != 1-i || i == 0 && (runs[0].State != store.RunWaiting || runs[0].Trigger.Source != row.Source) {
			t.Fatal(runs)
		}
		if w := do(h, "POST", "/api/"+path+"/send", `{"text":"blocked"}`, nil); w.Code != http.StatusNotImplemented || fc.sends.Load() != 0 {
			t.Fatal(w.Code, "unexpected send")
		}
	}
	if w := do(h, "POST", "/api/conversations/"+url.PathEscape(rows[0].ID)+"/read", "{}", nil); w.Code != 204 {
		t.Fatal(w.Code)
	}
	var unread []store.ConversationRow
	read("conversations?view=unread&source=notification%3Atest.one&source=notification%3Atest.two", &unread)
	if len(unread) != 1 || unread[0].ID != rows[1].ID {
		t.Fatal(unread)
	}
	pending = nil
	read("workflow-inbox", &pending)
	if pending[rows[0].ID] != 1 {
		t.Fatal("mark read cleared workflow")
	}
}
