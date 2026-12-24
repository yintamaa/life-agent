package toolcmd

import (
	"encoding/json"
	"os"
	"path/filepath"
	"slices"
	"testing"
)

func TestWindowsArguments(t *testing.T) {
	dir := filepath.Join(t.TempDir(), "npm 测试 & tools")
	if err := os.MkdirAll(filepath.Join(dir, "node_modules", "test"), 0700); err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(dir, "test.cmd")
	shim := `SET "_prog=node"
endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & set PATHEXT=%PATHEXT:;.JS;=;% & "%_prog%"  "%dp0%\node_modules\test\entry.js" %*
`
	if err := os.WriteFile(path, []byte(shim), 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "node_modules", "test", "entry.js"), []byte("console.log(JSON.stringify(process.argv.slice(2)))"), 0600); err != nil {
		t.Fatal(err)
	}
	args := []string{"--", "第一行\r\nsecond & echo %PATH% | !VALUE!", `C:\work folder\`, `"quoted"`, ""}
	cmd := CommandContext(t.Context(), path, args...)
	data, err := cmd.CombinedOutput()
	if err != nil {
		t.Fatal(err, string(data))
	}
	var got []string
	if json.Unmarshal(data, &got) != nil || !slices.Equal(got, args) {
		t.Fatal(string(data))
	}
	for _, bad := range []string{"@echo on", shim + shim, `@"%dp0%\..\other.exe" %*`} {
		if err := os.WriteFile(path, []byte(bad), 0600); err != nil {
			t.Fatal(err)
		}
		if CommandContext(t.Context(), path, "--version").Err == nil {
			t.Fatal("accepted an unrecognized command file")
		}
	}
}
