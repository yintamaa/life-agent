package agent

import (
	"context"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
)

func TestT3ReenterRegisteredProject(t *testing.T) {
	dir := t.TempDir()
	bin := filepath.Join(dir, "t3")
	for _, tc := range []struct {
		diagnostic string
		ok         bool
	}{
		{"echo 'ERROR: ProjectAlreadyExistsError: An active project already exists'", true},
		{"echo ProjectAlreadyExistsError >&2", true},
		{"echo ServerUnavailable >&2", false},
	} {
		if err := os.WriteFile(bin, []byte("#!/bin/sh\n"+tc.diagnostic+"\nexit 1\n"), 0700); err != nil {
			t.Fatal(err)
		}
		err := (&T3{Path: bin}).project(context.Background(), Spec{Workdir: dir})
		if (err == nil) != tc.ok {
			t.Fatalf("diagnostic %q, got %v", tc.diagnostic, err)
		}
	}
}

func TestT3ModelFailureBeforeThreadCreation(t *testing.T) {
	diagnostic := "Model private-id is not advertised by provider private-provider. Advertised models: private-list"
	for _, tc := range []struct {
		diagnostic, out, session, want string
	}{
		{diagnostic, "", "", "t3.model"},
		{"no default model", "", "", "t3.model"},
		{diagnostic, "", "existing-thread", "核对，避免重复提交"},
		{diagnostic, "partial receipt", "", "核对，避免重复提交"},
		{"lost connection", "", "", "核对，避免重复提交"},
	} {
		exit := &exec.ExitError{Stderr: []byte(tc.diagnostic)}
		err := t3Result([]byte(tc.out), exit, tc.session, func(e Event) { t.Fatal(e) })
		if err == nil || !strings.Contains(err.Error(), tc.want) || strings.Contains(err.Error(), "private-") {
			t.Fatalf("diagnostic %q, got %v", tc.diagnostic, err)
		}
	}
}

func TestT3NeedsMatchingCompletion(t *testing.T) {
	ok := []byte(`{"threadId":"mcp:a","runId":"run:a","status":"completed","reply":"answer","error":null}`)
	for _, tc := range []struct {
		json []byte
		err  error
		want string
	}{
		{ok, nil, "mcp:b"}, {ok, errors.New("exit"), "mcp:a"},
		{[]byte(`{"threadId":"mcp:a","runId":"r","status":"waiting"}`), nil, ""},
		{[]byte(`{"threadId":"mcp:a","runId":"r","status":"failed","error":"401"}`), nil, ""},
		{[]byte(`{"threadId":"mcp:a","runId":"r","status":"completed","reply":""}`), nil, ""},
		{[]byte("not-json"), nil, ""},
	} {
		if err := t3Result(tc.json, tc.err, tc.want, func(e Event) {
			if e.Type == EvResult || e.Type == EvText {
				t.Fatal(e)
			}
		}); err == nil {
			t.Fatal(tc)
		}
	}
	var got []Event
	if err := t3Result(ok, nil, "mcp:a", func(e Event) { got = append(got, e) }); err != nil || len(got) != 3 || got[0].SessionID != "mcp:a" || got[2].Text != "answer" {
		t.Fatal(got, err)
	}
}
func TestTraeNativePermissions(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "traecli")
	const script = `#!/bin/sh
case "$*" in *--sandbox*|*--approval*) exit 1;; esac
cat >/dev/null
echo '{"type":"thread.started","thread_id":"12345678-1234-1234-1234-123456789012"}'
echo '{"type":"item.completed","item":{"type":"agent_message","text":"reply"}}'
echo '{"type":"turn.completed"}'
`
	if err := os.WriteFile(path, []byte(script), 0700); err != nil {
		t.Fatal(err)
	}
	for _, session := range []string{"", "12345678-1234-1234-1234-123456789012"} {
		spec := Spec{Workdir: dir, SessionID: session, Prompt: "test"}
		if err := (&Trae{Path: path}).Run(t.Context(), spec, func(Event) {}); err != nil {
			t.Fatal(err)
		}
	}
}

func TestTraeRequiresSessionAndCompletedTurn(t *testing.T) {
	const id = "12345678-1234-1234-1234-123456789012"
	lines := []string{`{"type":"thread.started","thread_id":"` + id + `"}`, `{"type":"item.completed","item":{"type":"agent_message","text":"reply"}}`, `{"type":"turn.completed"}`}
	for _, tc := range []struct {
		expected string
		lines    []string
		ok       bool
	}{
		{id, lines, true}, {"", lines, true}, {"", lines[:2], false}, {"", lines[1:], false}, {"wrong", lines, false}, {"", append(lines, `{"type":"turn.failed"}`), false},
	} {
		var turn = traeTurn{expected: tc.expected}
		var final string
		emit := func(e Event) {
			if e.Type == EvResult {
				final = e.Text
			}
		}
		for _, l := range tc.lines {
			turn.consume([]byte(l), emit)
		}
		if (turn.finish(emit) == nil) != tc.ok || (final == "reply") != tc.ok {
			t.Fatal(tc)
		}
	}
}
func TestNoRestrictedNativeRuns(t *testing.T) {
	for _, cli := range []Runtime{&T3{}, &Trae{}} {
		for _, s := range []Spec{{ReadOnly: true}, {ForkFrom: "x"}, {PublishInput: func(LiveInput) {}}, {Effort: "high"}} {
			if err := cli.Run(context.Background(), s, func(Event) { t.Fatal("emitted") }); err == nil {
				t.Fatal(cli.Name())
			}
		}
	}
}
