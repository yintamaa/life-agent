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
	edit := Editor(path, c, Live{Triage: func(engine *triage.Engine) { live = engine }})
	first, err := edit(nil)
	if err != nil {
		t.Fatal(err)
	}
	raw, _ := json.Marshal(first)
	if strings.Contains(string(raw), "private-value") {
		t.Fatal("secret exposed")
	}
	for key, value := range map[string]string{"triage.mute_patterns": "[", "node.max_concurrent": "-1", "node.approval.timeout": "0m", "assistant.max_open": "0", "qq.access_token": "x", "node.outside.control": "true", "device.enabled": "yes", "device.keep_otp": "true"} {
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

func TestDeviceInboxRequiresRestartAndKeepsExistingFilters(t *testing.T) {
	path := filepath.Join(t.TempDir(), "config.yaml")
	if err := os.WriteFile(path, []byte("device:\n  keep_otp: false\n  im_apps: {app: Chat}\n"), 0600); err != nil {
		t.Fatal(err)
	}
	startup, err := Load(path)
	if err != nil {
		t.Fatal(err)
	}
	edit := Editor(path, startup, Live{Triage: func(*triage.Engine) { t.Fatal("unexpected live change") }})
	read := func(result configedit.Snapshot, value string, pending bool) {
		t.Helper()
		for _, field := range result.Fields {
			if field.Key == "device.enabled" && field.Kind == "bool" && field.Group == "device" &&
				field.Value == value && field.Pending == pending {
				return
			}
		}
		t.Fatalf("missing device.enabled=%s, pending=%t", value, pending)
	}
	snap, err := edit(nil)
	if err != nil {
		t.Fatal(err)
	}
	read(snap, "false", false)
	next, err := edit(&configedit.Change{Version: snap.Version, Values: map[string]string{"device.enabled": "true"}})
	if err != nil {
		t.Fatal(err)
	}
	read(next, "true", true)
	if startup.Device.Enabled {
		t.Fatal("changed the running receiver")
	}
	c, err := Load(path)
	if err != nil || !c.Device.Enabled || c.Device.KeepOTP || c.Device.IMApps["app"] != "Chat" {
		t.Fatal("receiver or existing filters lost", err)
	}
	reloaded := Editor(path, c, Live{})
	snap, err = reloaded(nil)
	if err != nil {
		t.Fatal(err)
	}
	read(snap, "true", false)
	off, err := reloaded(&configedit.Change{Version: snap.Version, Values: map[string]string{"device.enabled": "false"}})
	if err != nil {
		t.Fatal(err)
	}
	read(off, "false", true)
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

func TestEditorConfirmsNodeSettings(t *testing.T) {
	path := filepath.Join(t.TempDir(), "config.yaml")
	if err := os.WriteFile(path, []byte("node: {enabled: true, max_concurrent: 2}\n"), 0600); err != nil {
		t.Fatal(err)
	}
	startup, err := Load(path)
	if err != nil {
		t.Fatal(err)
	}
	actual := &NodeValues{MaxConcurrent: 2, ApprovalTimeout: 30 * time.Minute, Ready: true}
	reloads := 0
	edit := Editor(path, startup, Live{Node: func(reload bool) *NodeValues {
		if reload {
			reloads++
		}
		return actual
	}})
	var snapshot configedit.Snapshot
	check := func(change map[string]string, live, pending bool) {
		t.Helper()
		var request *configedit.Change
		if change != nil {
			request = &configedit.Change{Version: snapshot.Version, Values: change}
		}
		snapshot, err = edit(request)
		if err != nil {
			t.Fatal(err)
		}
		n := 0
		for _, f := range snapshot.Fields {
			if f.Group == "node" {
				n++
				if f.Live != live || f.Pending != pending {
					t.Fatal(f)
				}
			} else if f.Live {
				t.Fatal("node state leaked into another group")
			}
		}
		if n != 2 {
			t.Fatal(n)
		}
	}
	check(nil, true, false)
	check(map[string]string{"node.max_concurrent": "4", "node.approval.timeout": "5m"}, true, true)
	actual.MaxConcurrent, actual.ApprovalTimeout = 4, 5*time.Minute
	check(nil, true, false)
	actual.Ready = false
	check(nil, true, true)
	actual = nil
	check(map[string]string{"team.max_rounds": "2"}, false, false)
	if reloads != 1 {
		t.Fatal("only a node edit can request a reload", reloads)
	}
}
