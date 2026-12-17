package extension

import (
	"bytes"
	"encoding/base64"
	"encoding/json"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
)

func isolatedSession(t *testing.T) *sessionFile {
	t.Helper()
	home := t.TempDir()
	for _, env := range []string{"HOME", "XDG_CONFIG_HOME", "AppData"} {
		t.Setenv(env, home)
	}
	f, err := newSessionFile(t.TempDir(), "test-package", LarkxSource)
	if err != nil {
		t.Fatal(err)
	}
	return f
}

func TestSessionFileRotationAndLogout(t *testing.T) {
	f := isolatedSession(t)
	s := &session{file: f}
	save := func(value string) error {
		payload, _ := json.Marshal(map[string]string{"data": base64.StdEncoding.EncodeToString([]byte(value))})
		_, err := s.request("connector.secrets.save", payload)
		return err
	}
	for _, value := range []string{"first-fixture", "refreshed-fixture"} {
		if err := save(value); err != nil {
			t.Fatal(err)
		}
		data, err := os.ReadFile(f.path)
		encoded := base64.StdEncoding.EncodeToString([]byte(value))
		if err != nil || bytes.Contains(data, []byte(value)) || bytes.Contains(data, []byte(encoded)) {
			t.Fatal("expected ciphertext", err)
		}
		s = &session{file: f}
		got, err := s.request("connector.secrets.load", nil)
		if err != nil || got.(map[string]string)["data"] != encoded {
			t.Fatal("not restored", err)
		}
	}
	if _, err := s.request("connector.secrets.save", json.RawMessage("{}")); err == nil {
		t.Fatal("accepted invalid refresh")
	}
	if value, err := f.load(); err != nil || value == "" {
		t.Fatal("lost prior login")
	}
	for range 2 {
		if _, err := s.request("connector.secrets.delete", nil); err != nil {
			t.Fatal(err)
		}
	}
	if save("late refresh") == nil {
		t.Fatal("revived session")
	}
	if value, err := f.load(); err != nil || value != "" {
		t.Fatal("still signed in")
	}
}

func TestSessionFileIsolationAndCorruption(t *testing.T) {
	f := isolatedSession(t)
	if err := f.save("example"); err != nil {
		t.Fatal(err)
	}
	other := *f
	other.scope[0] ^= 1
	if v, err := other.load(); err == nil || v != "" {
		t.Fatal("wrong installation accepted")
	}
	if runtime.GOOS != "windows" {
		dir, _ := os.UserConfigDir()
		for _, path := range []string{f.path, filepath.Join(dir, "life-agent", "session.key")} {
			info, err := os.Stat(path)
			if err != nil || info.Mode().Perm() != 0600 {
				t.Fatal("unsafe permissions")
			}
			if err := os.Chmod(path, 0644); err != nil {
				t.Fatal(err)
			}
			if _, err := f.load(); err == nil {
				t.Fatal("accepted public session data")
			}
			if err := os.Chmod(path, 0600); err != nil {
				t.Fatal(err)
			}
		}
	}
	if err := os.WriteFile(f.path, []byte("invalid"), 0600); err != nil {
		t.Fatal(err)
	}
	s := &session{file: f}
	if _, err := s.request("connector.secrets.load", nil); err == nil || !strings.Contains(s.loginHint(), "无法恢复") {
		t.Fatal("corruption not reported")
	}
	if err := f.save("replaced"); err != nil {
		t.Fatal(err)
	}
	if got, err := f.load(); err != nil || got != "replaced" {
		t.Fatal("could not replace bad file")
	}
}
