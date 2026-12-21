package agent

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestAgyRun(t *testing.T) {
	const id = "11111111-1111-1111-1111-111111111111"
	d := t.TempDir()
	a := Agy{Path: filepath.Join(d, "agy")}
	script := `#!/bin/sh
printf '%s\n' "$@" > args
echo '{"event":"init","conversation_id":"` + id + `"}'
echo '{"event":"step_update","step_update":{"step_type":"agent_response","text_delta":"ok"}}'
echo '{"event":"result","result":{"conversation_id":"` + id + `","status":"SUCCESS","response":"ok","usage":{"input_tokens":2,"cache_read_tokens":3,"output_tokens":1}}}'
`
	if err := os.WriteFile(a.Path, []byte(script), 0700); err != nil {
		t.Fatal(err)
	}
	for _, sid := range []string{"", id} {
		var got []Event
		err := a.Run(context.Background(), Spec{Workdir: d, SessionID: sid, Effort: "medium", Model: "fixture", Prompt: "--dangerously-skip-permissions"}, func(e Event) { got = append(got, e) })
		if err != nil || len(got) != 3 || got[0].SessionID != id || got[1].Text != "ok" || got[2].Type != EvResult || got[2].IsError {
			t.Fatal(got, err)
		}
		if got[2].Usage == nil || got[2].Usage.Total() != 6 || got[2].Usage.CacheRead != 3 {
			t.Fatal(got[2].Usage)
		}
		b, _ := os.ReadFile(filepath.Join(d, "args"))
		args := string(b)
		if !strings.Contains(args, "--model\nfixture\n--effort\nmedium\n") || strings.Contains(args, "--sandbox") || !strings.Contains(args, "--disable-slash-commands\n") || !strings.HasSuffix(args, "--print=--dangerously-skip-permissions\n") || strings.Contains(args, "--conversation\n"+id) != (sid != "") {
			t.Fatal(args)
		}
	}
	for _, s := range []Spec{{ReadOnly: true}, {ForkFrom: id}, {SessionID: "--bad"}, {SessionID: "22222222-1111-1111-1111-111111111111"}} {
		s.Workdir = d
		if a.Run(context.Background(), s, func(Event) {}) == nil {
			t.Fatal(s)
		}
	}
	if err := os.WriteFile(a.Path, []byte(strings.ReplaceAll(script, "SUCCESS", "ERROR")), 0700); err != nil {
		t.Fatal(err)
	}
	if a.Run(context.Background(), Spec{Workdir: d}, func(Event) {}) == nil {
		t.Fatal("failed result accepted")
	}
}

func TestAgyTranscript(t *testing.T) {
	l := ParseAgyTranscript([]byte(`{"type":"USER_INPUT","source":"USER_EXPLICIT","content":"<USER_REQUEST>hello</USER_REQUEST><ADDITIONAL_METADATA>private</ADDITIONAL_METADATA>"}`))
	if !l.TurnStart || len(l.Events) != 1 || l.Events[0].Text != "hello" {
		t.Fatal(l)
	}
	for _, line := range []string{`{"type":"SYSTEM_MESSAGE","content":"private"}`, `{"type":"USER_INPUT","source":"SYSTEM","content":"private"}`, `{"type":"PLANNER_RESPONSE","thinking":"private"}`, `{"type":"USER_INPUT","source":"USER_EXPLICIT","content":"<USER_REQUEST>partial"}`} {
		if len(ParseAgyTranscript([]byte(line)).Events) != 0 {
			t.Fatal(line)
		}
	}
}
