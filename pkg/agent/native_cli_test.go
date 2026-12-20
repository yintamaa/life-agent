package agent

import (
	"context"
	"errors"
	"testing"
)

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
