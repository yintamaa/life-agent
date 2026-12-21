package node

import (
	"context"
	"encoding/json"
	"path/filepath"
	"strings"
	"testing"

	"github.com/yintamaa/life-agent/pkg/dialog"
)

func TestOutsideSearchAndExactRead(t *testing.T) {
	current := &Node{}
	scanner := &current.outside
	scanner.files = map[string]outsideFile{}
	for _, sample := range []struct{ runtime, visible, excluded string }{
		{"codex", `{"type":"response_item","payload":{"type":"message","role":"user","content":[{"text":"旧记录"}]}}`, `{"type":"response_item","payload":{"type":"message","role":"developer","content":[{"text":"内部"}]}}`},
		{"claude-code", `{"type":"user","message":{"content":"旧记录"}}`, `{"type":"user","isSidechain":true,"message":{"content":"内部"}}`},
		{"agy", `{"type":"USER_INPUT","source":"USER_EXPLICIT","content":"旧记录"}`, `{"type":"USER_INPUT","source":"SYSTEM","content":"内部"}`},
	} {
		path := filepath.Join(t.TempDir(), "data.jsonl")
		writeFile(t, path, strings.Repeat(sample.visible+"\n", 31)+sample.excluded+"\n"+`{"padding":"`+strings.Repeat("x", eventsTail)+`"}`+"\n")
		id := sample.runtime + ":11111111"
		scanner.files[id] = outsideFile{path: path, runtime: sample.runtime}
		tail, err := current.OutsideEvents(id, 0)
		if err != nil || len(tail) != 0 {
			t.Fatalf("expected record outside tail %s %v", sample.runtime, err)
		}
		request := OutsideSearch{Search: dialog.Search{Query: "旧记录"}, IDs: []string{id}}
		page, err := current.SearchOutside(t.Context(), request)
		if err != nil || len(page.Hits) != dialog.PageSize || page.Next == nil {
			t.Fatalf("%s hits=%d err=%v", sample.runtime, len(page.Hits), err)
		}
		events, err := current.OutsideEvents(id, page.Hits[0].Seq-1)
		if err != nil || len(events) == 0 || events[0].Seq != page.Hits[0].Seq || events[0].Text != "旧记录" {
			t.Fatal(sample.runtime, err, len(events))
		}
		request.Before = page.Next
		last, err := current.SearchOutside(t.Context(), request)
		if err != nil || len(last.Hits) != 1 || last.Hits[0].Seq <= request.Before.Seq || last.Next != nil {
			t.Fatal(last, err)
		}
		request.Before = nil
		request.Query = "内部"
		raw, _ := json.Marshal(request)
		result, err := (&Client{node: current}).handle(t.Context(), Frame{Method: "outside_search", Params: raw})
		if err != nil || len(result.(dialog.Page).Hits) != 0 {
			t.Fatal(result, err)
		}
	}
	request := OutsideSearch{Search: dialog.Search{Query: "旧记录"}, IDs: []string{"../../not-listed"}}
	page, err := current.SearchOutside(t.Context(), request)
	if err != nil || len(page.Hits) != 0 || page.Skipped != 1 {
		t.Fatal(page, err)
	}
	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	if _, err := current.SearchOutside(ctx, request); err == nil {
		t.Fatal("did not cancel")
	}
	current.cfg.Outside.Disabled = true
	if _, err := current.SearchOutside(t.Context(), request); err == nil {
		t.Fatal("searched despite disabled discovery")
	}
}

func TestOutsideChildReadOnly(t *testing.T) {
	scanner := fixture(t)
	scanner.history = &outsideHistory{path: filepath.Join(t.TempDir(), "index")}
	scanner.init()
	path := scanner.codexRollout(tidExec)
	header := `{"type":"session_meta","payload":{"id":"` + tidExec + `","cwd":"/src/collie","timestamp":"2026-12-11T09:58:00Z","thread_source":"subagent","agent_nickname":"检查员","source":{"subagent":{"thread_spawn":{"parent_thread_id":"` + tidLive + `"}}}}}`
	writeFile(t, path, header+"\n"+strings.Join([]string{
		`{"type":"response_item","timestamp":"2026-12-11T09:57:00Z","payload":{"type":"message","role":"assistant","content":[{"text":"继承的父记录"}]}}`,
		`{"type":"event_msg","timestamp":"2026-12-11T09:59:00Z","payload":{"type":"task_started"}}`,
		`{"type":"response_item","timestamp":"2026-12-11T09:59:02Z","payload":{"type":"message","role":"assistant","content":[{"text":"检查完成"}]}}`,
		`{"type":"event_msg","timestamp":"2026-12-11T09:59:04Z","payload":{"type":"exec_approval_request"}}`, "",
	}, "\n"))
	found := false
	for _, row := range scanner.scan(t.Context()) {
		if row.SessionID == tidExec {
			t.Fatal("child promoted to window")
		}
		if row.SessionID == tidLive {
			found = true
			if len(row.Subagents) != 1 || row.Subagents[0].Title != "检查员" || row.Subagents[0].State != OutsideNeeds || row.Subagents[0].LastText != "检查完成" {
				t.Fatal(row.Subagents)
			}
		}
	}
	if !found {
		t.Fatal("parent missing")
	}
	if _, err := scanner.events("codex:"+tidExec, 0); err == nil {
		t.Fatal("child is addressable as an independent session")
	}
	if _, ok := scanner.history.entries[path]; ok {
		t.Fatal("child stored as an independent history")
	}
	outerTimestamp := strings.Replace(header, `"timestamp":"2026-12-11T09:58:00Z",`, "", 1)
	outerTimestamp = strings.Replace(outerTimestamp, `"payload":`, `"timestamp":"2026-12-11T09:58:00Z","payload":`, 1)
	writeFile(t, path, outerTimestamp+"\n"+`{"type":"response_item","timestamp":"2026-12-11T10:00:00Z","payload":{"type":"message","role":"assistant","content":[{"text":"检查完成"}]}}`+"\n")
	if child, ok := readCodexChild(path, false); !ok || child.LastText != "检查完成" || child.State != OutsideStopped {
		t.Fatal(child, ok)
	}
	writeFile(t, path, strings.Replace(header, `"thread_source":"subagent"`, `"parent_thread_id":"`+tidDone+`"`, 1)+"\n")
	if _, ok := readCodexChild(path, true); ok {
		t.Fatal("conflicting parents")
	}
}
