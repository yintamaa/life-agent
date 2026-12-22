package agent

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestVerifyNativeTools(t *testing.T) {
	for _, tc := range []struct {
		runner                   func(string) Runtime
		version, command, output string
	}{
		{func(p string) Runtime { return &Codex{Path: p} }, "codex-cli 0.179.0", "login status", ""},
		{func(p string) Runtime { return &ClaudeCode{Path: p} }, "2.1.322 (Claude Code)", "auth status --json", `{"loggedIn":true,"unrelated":"private"}`},
		{func(p string) Runtime { return &Agy{Path: p} }, "agy v1.6.1", "login --status", ""},
		{func(p string) Runtime { return &T3{Path: p} }, "t3 v0.1.11", "thread start --help", "--wait --json"},
		{func(p string) Runtime { return &Trae{Path: p} }, "traecli 0.225.0", "login status", ""},
	} {
		t.Run(tc.runner("").Name(), func(t *testing.T) {
			dir := t.TempDir()
			path := filepath.Join(dir, "candidate")
			if err := os.WriteFile(path, []byte(`#!/bin/sh
case "$*" in
  --version) echo "$VERSION";;
  "$CHECK") echo "$REPLY"; exit "$STATUS";;
  models) echo "$MODELS";;
  *) echo "$*" > "$0.unexpected"; exit 1;;
esac
`), 0700); err != nil {
				t.Fatal(err)
			}
			r := tc.runner(path)
			t.Setenv("VERSION", tc.version)
			t.Setenv("CHECK", tc.command)
			t.Setenv("REPLY", tc.output)
			t.Setenv("MODELS", "id  name\nvalid  A model")
			t.Setenv("STATUS", "0")
			ctx := t.Context()
			if v, err := Verify(ctx, r); err != nil || v != tc.version {
				t.Fatalf("good command %q %v", v, err)
			}
			reject := func() {
				t.Helper()
				v, err := Verify(ctx, r)
				if err == nil || strings.Contains(v+err.Error(), "private") {
					t.Fatalf("accepted or exposed CLI output %q %v", v, err)
				}
			}
			t.Setenv("STATUS", "1")
			t.Setenv("REPLY", "private")
			reject()
			t.Setenv("STATUS", "0")
			switch r.Name() {
			case "claude-code":
				t.Setenv("REPLY", `{"loggedIn":false}`)
				reject()
				t.Setenv("REPLY", "not-json")
				reject()
			case "agy":
				t.Setenv("MODELS", "id  name\nverify  https://private")
				reject()
			case "t3":
				t.Setenv("REPLY", "--wait")
				reject()
			}
			t.Setenv("VERSION", "other-cli 1.0.0 private")
			reject()
			t.Setenv("VERSION", "")
			reject()
			cancelled, cancel := context.WithCancel(ctx)
			cancel()
			if _, err := Verify(cancelled, r); err == nil {
				t.Fatal("cancelled probe succeeded")
			}
			if _, err := os.Stat(path + ".unexpected"); !os.IsNotExist(err) {
				t.Fatal("unexpected tool invocation")
			}
		})
	}
}
