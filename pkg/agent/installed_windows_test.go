package agent

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// Run only with isolated, public CLI installations on a local Windows test volume.
func TestWindowsInstalledCLI(t *testing.T) {
	dir := os.Getenv("MOKI_TEST_CLI_BIN")
	if dir == "" {
		t.Skip("set MOKI_TEST_CLI_BIN to an isolated npm bin directory")
	}
	t.Setenv("CODEX_HOME", t.TempDir())
	t.Setenv("CLAUDE_CONFIG_DIR", t.TempDir())
	t.Setenv("CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC", "1")
	t.Setenv("TRAECLI_HOME", t.TempDir())
	tools := []Runtime{&Codex{Path: filepath.Join(dir, "codex.cmd")}, &ClaudeCode{Path: filepath.Join(dir, "claude.cmd")}, &T3{Path: filepath.Join(dir, "t3.cmd")}}
	if extra := os.Getenv("MOKI_TEST_NATIVE_CLIS"); extra != "" {
		tools = append(tools, &Agy{Path: filepath.Join(extra, "agy.exe"), ConfigDir: t.TempDir()}, &Trae{Path: filepath.Join(extra, "traecli.cmd")})
	}
	for _, cli := range tools {
		t.Run(cli.Name(), func(t *testing.T) {
			version, err := cli.Detect(t.Context())
			if err != nil || !cliVersion[cli.Name()].MatchString(version) {
				t.Fatal(version, err)
			}
			t.Log(version)
			_, err = Verify(t.Context(), cli)
			if cli.Name() == "t3" {
				if err != nil {
					t.Fatal(err)
				}
				return
			}
			if err == nil || !strings.Contains(err.Error(), "登录") {
				t.Fatalf("expected login recovery, got %v", err)
			}
		})
	}
}

func TestWindowsPublicLauncher(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "traecli.cmd")
	binary := filepath.Join(dir, "traex.exe")
	marker := filepath.Join(dir, "trae-installation.json")
	put := func(file, data string) {
		t.Helper()
		if err := os.WriteFile(file, []byte(data), 0600); err != nil {
			t.Fatal(err)
		}
	}
	launcher := "@echo off\r\n\"%~dp0traex.exe\" %*\r\n"
	put(path, launcher)
	put(binary, "")
	if PublicTraeCandidate(path) || PublicTraeCandidate(binary) {
		t.Fatal("unidentified installation")
	}
	put(marker, `{"channel":"private"}`)
	if PublicTraeCandidate(path) {
		t.Fatal("non-public installation")
	}
	put(marker, `{"channel":"public"}`)
	if !PublicTraeCandidate(path) {
		t.Fatal("public launcher rejected")
	}
	put(path, launcher+"echo extra\r\n")
	if PublicTraeCandidate(path) {
		t.Fatal("non-standard launcher")
	}
}
