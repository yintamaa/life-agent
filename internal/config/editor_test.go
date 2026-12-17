package config

import (
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/yintamaa/life-agent/internal/triage"
	"github.com/yintamaa/life-agent/pkg/configedit"
)

func TestEditor(t *testing.T) {
	path := filepath.Join(t.TempDir(), "config.yaml")
	source := []byte("# keep\nnode: {enabled: true, max_concurrent: 2}\nqq: {access_token: private-value}\nother: {future: 42}\n")
	if err := os.WriteFile(path, source, 0600); err != nil {
		t.Fatal(err)
	}
	c, err := Load(path)
	if err != nil {
		t.Fatal(err)
	}
	var live *triage.Engine
	edit := Editor(path, c, func(engine *triage.Engine) { live = engine })
	first, err := edit(nil)
	if err != nil {
		t.Fatal(err)
	}
	raw, _ := json.Marshal(first)
	if strings.Contains(string(raw), "private-value") {
		t.Fatal("secret exposed")
	}
	for key, value := range map[string]string{"triage.mute_patterns": "[", "node.max_concurrent": "-1", "node.approval.timeout": "0m", "assistant.max_open": "0", "qq.access_token": "x", "node.outside.control": "true"} {
		if _, err = edit(&configedit.Change{Version: first.Version, Values: map[string]string{key: value}}); !errors.Is(err, configedit.ErrInvalid) {
			t.Fatal(key, err)
		}
	}
	if live != nil {
		t.Fatal("invalid update applied")
	}
	change := &configedit.Change{Version: first.Version, Values: map[string]string{"triage.mention_all": "true", "triage.vip": "a\nb", "node.max_concurrent": "3", "node.approval.timeout": "1h", "team.max_rounds": "5", "assistant.max_open": "12"}}
	next, err := edit(change)
	if err != nil {
		t.Fatal(err)
	}
	if live == nil || !live.MentionAll() {
		t.Fatal("live rules missing")
	}
	pending := 0
	for _, f := range next.Fields {
		if f.Pending {
			pending++
		}
	}
	if pending != 4 {
		t.Fatal(pending)
	}
	if _, err = edit(change); !errors.Is(err, configedit.ErrConflict) {
		t.Fatal(err)
	}
	data, _ := os.ReadFile(path)
	if !strings.Contains(string(data), "# keep") || !strings.Contains(string(data), "future: 42") {
		t.Fatal("lost comment or unknown key")
	}
	loaded, err := Load(path)
	if err != nil || loaded.QQ.AccessToken != "private-value" || loaded.Node.Approval.Timeout != time.Hour || loaded.Team.MaxRounds != 5 || len(loaded.Triage.VIP) != 2 {
		t.Fatal("wrong reload", err)
	}
}

func TestExamplePatch(t *testing.T) {
	b, err := os.ReadFile("../../config.example.yaml")
	if err != nil {
		t.Fatal(err)
	}
	c, err := decodeConfig(b, "example")
	if err != nil {
		t.Fatal(err)
	}
	if _, _, err = patch(b, c, map[string]string{"triage.vip": "test", "team.max_rounds": "3"}); err != nil {
		t.Fatal(err)
	}
}
