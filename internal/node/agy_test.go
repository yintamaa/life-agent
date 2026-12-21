package node

import (
	"context"
	"database/sql"
	"os"
	"path/filepath"
	"testing"
)

func TestAgyWorkspaceAlias(t *testing.T) {
	d := t.TempDir()
	alias := filepath.Join(t.TempDir(), "alias")
	if err := os.Symlink(d, alias); err != nil {
		t.Skip(err)
	}
	if !sameAgyWorkdir(d, alias) || sameAgyWorkdir(alias, t.TempDir()) || sameAgyWorkdir("", d) {
		t.Fatal("incorrect workspace match")
	}
}

func TestAgyHistory(t *testing.T) {
	ctx := context.Background()
	d := t.TempDir()
	db, err := sql.Open("sqlite", filepath.Join(d, "conversation_summaries.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	_, err = db.Exec(`CREATE TABLE conversation_summaries(conversation_id TEXT,title TEXT,workspace_uris TEXT,last_modified_time TEXT,parent_conversation_id TEXT,nesting_depth INTEGER)`)
	if err != nil {
		t.Fatal(err)
	}
	for i, id := range []string{sidWork, sidIdle, sidSDK} {
		_, err = db.Exec(`INSERT INTO conversation_summaries VALUES(?,'name','["file:///src/app%20x"]','2026-12-01T00:00:00Z','',?)`, id, i/2)
		if err != nil {
			t.Fatal(err)
		}
		writeFile(t, filepath.Join(d, "conversations", id+".db"), "")
		writeFile(t, filepath.Join(d, "presence", id+".lock"), "")
		writeFile(t, filepath.Join(d, "brain", id, ".system_generated", "logs", "transcript.jsonl"), `{"type":"USER_INPUT","source":"USER_EXPLICIT","content":"<USER_REQUEST>hello</USER_REQUEST>"}`+"\n"+`{"type":"PLANNER_RESPONSE","content":"reply","thinking":"hidden"}`+"\n"+`{"type":`)
	}
	cfg := Config{DataDir: d, Agy: RuntimeConfig{Enabled: true}, Workspaces: []Workspace{{Name: "app", Path: "/src/app x"}}, Outside: OutsideConfig{AgyDir: d, CodexDir: t.TempDir(), ClaudeDir: t.TempDir()}}
	n, err := New(cfg, nil, "/bin/true")
	if err != nil {
		t.Fatal(err)
	}
	s := &n.outside
	s.held = func(context.Context, []string, int) (map[string]int, error) {
		return map[string]int{sidWork + ".lock": 123}, nil
	}
	list := s.scan(ctx)
	if len(list) != 2 || list[0].State != OutsideIdle || list[0].ResumeOriginal || list[1].SessionID != sidIdle || !list[1].ResumeOriginal || list[1].State != OutsideStopped {
		t.Fatal(list)
	}
	evs, err := s.events("agy:"+sidIdle, 0)
	if err != nil || len(evs) != 2 || evs[1].Text != "reply" {
		t.Fatal(evs, err)
	}
	if err := s.validateAgyResume(ctx, sidIdle, "/other"); err == nil {
		t.Fatal("wrong workspace")
	}
	path := filepath.Join(d, "presence", sidIdle+".lock")
	f, err := os.Open(path)
	if err != nil {
		t.Fatal(err)
	}
	if err := s.validateAgyResume(ctx, sidIdle, "/src/app x"); err == nil {
		t.Fatal("open session")
	}
	f.Close()
	if err := os.Remove(path); err != nil {
		t.Fatal(err)
	}
	if err := s.validateAgyResume(ctx, sidIdle, "/src/app x"); err != nil {
		t.Fatal(err)
	}
	s.history = nil
	if live := s.scan(ctx); len(live) != 1 || live[0].SessionID != sidWork {
		t.Fatal(live)
	}
}
