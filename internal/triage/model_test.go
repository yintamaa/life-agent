package triage

import (
	"context"
	"os"
	"path/filepath"
	"testing"
)

func TestBatchCLI(t *testing.T) {
	path := filepath.Join(t.TempDir(), "fake-codex")
	err := os.WriteFile(path, []byte(`#!/bin/sh
case "$*" in *private-text*) exit 1;; esac
case "$*" in *--ephemeral*read-only*) ;; *) exit 2;; esac
while [ "$1" != "--output-last-message" ]; do
  if [ "$1" = "--model" ]; then shift; model=$1; fi
  shift || exit 3
done
test "$model" = "test-model" || exit 5
grep -q 'private-text' || exit 4
echo '[{"index":1,"tier":"action","reason":"需要确认","actions":[{"line":1,"quote":"private-text"}]}]' > "$2"
`), 0700)
	if err != nil {
		t.Fatal(err)
	}
	result, err := ClassifyBatch(context.Background(), path, "test-model", []Input{{Index: 1, Lines: []Line{{Text: "private-text"}}}})
	if err != nil || result[1].Tier != "action" || len(result[1].Actions) != 1 || result[1].Actions[0].Quote != "private-text" {
		t.Fatal(result, err)
	}
}
func TestBatchRejectsMalformedResults(t *testing.T) {
	for _, bad := range []string{`[]`, `{"tier":"noise"}`, `[{"index":1,"tier":"noise","reason":"x"},{"index":1,"tier":"fyi","reason":"y"}]`, `[{"index":1,"tier":"discard","reason":"x"},{"index":2,"tier":"fyi","reason":"y"}]`} {
		if _, err := parseResults([]byte(bad), 2); err == nil {
			t.Fatal(bad)
		}
	}
}
