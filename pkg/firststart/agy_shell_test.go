package firststart

import (
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
)

func TestAgyShell(t *testing.T) {
	exe := filepath.Join(t.TempDir(), "Moki's #1 $test", "lifeagent")
	for _, tc := range []struct{ shell, path string }{{"fish", exe}, {"zsh", "relative"}, {"bash", exe + "\nagy"}} {
		if _, err := AgyShell(tc.shell, tc.path); err == nil {
			t.Fatal("invalid shell or executable accepted", tc)
		}
	}
	s, err := AgyShell("powershell", exe)
	if err != nil || !strings.Contains(s, "Moki''s #1 $test") || !strings.Contains(s, "agy @args") ||
		!strings.Contains(s, "-CommandType Application") || !strings.Contains(s, "-CommandType Alias,Function") {
		t.Fatal(s, err)
	}
	if runtime.GOOS == "windows" {
		return
	}
	for _, shell := range []string{"zsh", "bash"} {
		t.Run(shell, func(t *testing.T) {
			path, err := exec.LookPath(shell)
			if err != nil {
				t.Skip("shell unavailable")
			}
			script, err := AgyShell(shell, exe)
			if err != nil || !strings.Contains(script, "'\\''") {
				t.Fatal(script, err)
			}
			dir := t.TempDir()
			profile := filepath.Join(dir, "profile")
			if err := os.WriteFile(profile, []byte(script), 0600); err != nil {
				t.Fatal(err)
			}
			if err := os.WriteFile(filepath.Join(dir, "agy"), []byte("#!/bin/sh\nprintf 'native:<%s>' \"$@\"\n"), 0700); err != nil {
				t.Fatal(err)
			}
			// The same profile can be sourced twice. Redirection and existing
			// customizations must never be captured, including after a move.
			for _, tc := range []struct{ prefix, command, want string }{
				{"", `typeset -f agy >/dev/null && agy 'a b' </dev/null`, "native:<a b>"},
				{"function agy { printf mine; }", "agy", "mine"},
				{"alias agy='echo mine'", "alias agy", "echo mine"},
			} {
				args := []string{"--noprofile", "--norc"}
				if shell == "zsh" {
					args = []string{"-f"}
				}
				cmd := exec.Command(path, append(args, "-ic", tc.prefix+"\nsource ./profile\nsource ./profile\n"+tc.command)...)
				cmd.Dir, cmd.Env = dir, []string{"PATH=" + dir + ":/usr/bin:/bin", "HOME=" + dir, "TERM=dumb"}
				if out, err := cmd.Output(); err != nil || !strings.Contains(string(out), tc.want) {
					t.Fatalf("%s: got %q, %v", tc.command, out, err)
				}
			}
		})
	}
}
