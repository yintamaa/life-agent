package agent

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// Run only with isolated, public CLI installations in Windows CI.
func TestWindowsInstalledCLI(t *testing.T) {
	dir := os.Getenv("MOKI_TEST_CLI_BIN")
	if dir == "" {
		t.Skip("set MOKI_TEST_CLI_BIN to an isolated npm bin directory")
	}
	t.Setenv("CODEX_HOME", t.TempDir())
	t.Setenv("CLAUDE_CONFIG_DIR", t.TempDir())
	t.Setenv("CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC", "1")
	for _, cli := range []Runtime{&Codex{Path: filepath.Join(dir, "codex.cmd")}, &ClaudeCode{Path: filepath.Join(dir, "claude.cmd")}} {
		t.Run(cli.Name(), func(t *testing.T) {
			version, err := cli.Detect(t.Context())
			if err != nil || !cliVersion[cli.Name()].MatchString(version) {
				t.Fatal(version, err)
			}
			t.Log(version)
			if _, err := Verify(t.Context(), cli); err == nil || !strings.Contains(err.Error(), "登录") {
				t.Fatalf("expected login recovery, got %v", err)
			}
		})
	}
}
