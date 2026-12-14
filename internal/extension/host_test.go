package extension

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/yintamaa/life-agent/internal/connector"
	"github.com/yintamaa/life-agent/internal/model"
	"github.com/yintamaa/life-agent/internal/store"
	"github.com/yintamaa/life-agent/internal/triage"
)

func database(t *testing.T) *store.Store {
	t.Helper()
	tri, _ := triage.New(triage.Config{})
	db, err := store.Open(filepath.Join(t.TempDir(), "test.db"), tri)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { db.Close() })
	return db
}

// Opt in only with a trusted local checkout. The extension's own fixture
// backend needs no dependencies, server, account or network.
func TestOriginalLarkx(t *testing.T) {
	dir := os.Getenv("LIFEAGENT_TEST_LARKX")
	if dir == "" {
		t.Skip("set LIFEAGENT_TEST_LARKX to the original extensions/larkx directory")
	}
	ctx, cancel := context.WithTimeout(t.Context(), 30*time.Second)
	defer cancel()
	p, err := Inspect(Config{Dir: dir})
	if err != nil || p.ID != "larkx" {
		t.Fatal(err)
	}
	path, err := p.executable()
	if err != nil {
		t.Fatal(err)
	}
	data := t.TempDir()
	cmd := exec.Command(path)
	cmd.Dir = p.dir
	cmd.Env = []string{"HOME=" + data, "PATH=" + os.Getenv("PATH"), "LARKX_PERSONA_BACKEND=fixture", "PYTHONDONTWRITEBYTECODE=1"}
	proc, err := p.open(ctx, cmd, data, func() any {
		return map[string]string{"data": base64.StdEncoding.EncodeToString([]byte(`{"fixture":true}`))}
	})
	if err != nil {
		t.Fatal(err)
	}
	defer proc.close()
	r, err := p.check(ctx, proc)
	if err != nil || r.State != "ok" || len(r.Tools) == 0 {
		t.Fatal("handshake", r.State, len(r.Tools), err)
	}
	a := &Archive{pkg: p}
	a.live.Store(proc)
	db := database(t)
	select {
	case <-proc.changed:
	case <-ctx.Done():
		t.Fatal("no connector.changed")
	}
	// The initial event can arrive before the fixture has finished importing.
	// Once all rows are visible, replay from the cursor to verify deduplication.
	for complete := 0; complete < 2; {
		if err = a.sync(ctx, db, proc); err != nil {
			t.Fatal(err)
		}
		rows, err := db.Inbox(ctx, "all", nil, time.Time{}, "", 100)
		if err != nil {
			t.Fatal(err)
		}
		total := 0
		found := false
		for _, row := range rows {
			msgs, err := db.ListMessages(ctx, row.ID, time.Time{}, 100)
			if err != nil {
				t.Fatal(err)
			}
			total += len(msgs)
			for _, m := range msgs {
				if m.ImageCount == 0 {
					continue
				}
				target, err := db.MessageTarget(ctx, row.Conversation, m.ID)
				if err != nil {
					t.Fatal(err)
				}
				data, err := a.Image(ctx, row.NativeID, target, 0)
				if err != nil || !bytes.HasPrefix(data, []byte("\x89PNG")) {
					t.Fatal("archive.media", err)
				}
				found = true
			}
		}
		if complete == 0 && total < 8 {
			select {
			case <-ctx.Done():
				t.Fatalf("timed out with %d chats and %d messages", len(rows), total)
			case <-time.After(100 * time.Millisecond):
				continue
			}
		}
		complete++
		if len(rows) != 4 || total != 8 || !found {
			t.Fatal("archive", total, found)
		}
		t.Logf("larkx %s, %d tools, %d chats, %d messages, PNG media OK", p.Version, len(r.Tools), len(rows), total)
	}
}

const sample = `{"manifest_version":1,"id":"example","name":"Demo","version":"1","engines":{"plugin_protocol":1},"runtime":{"command":"fixture","args":["-test.run=^TestExtensionChild$","--","child"]},"contributes":{"connectors":[{"id":"demo","name":"Example","capabilities":["status","archive","events","tools","actions"]}],"ui":[]}}`

func fixture(t *testing.T) string {
	t.Helper()
	dir := t.TempDir()
	exe, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	src, err := os.Open(exe)
	if err != nil {
		t.Fatal(err)
	}
	defer src.Close()
	dst, err := os.OpenFile(filepath.Join(dir, "fixture"), os.O_CREATE|os.O_WRONLY, 0700)
	if err != nil {
		t.Fatal(err)
	}
	if _, err = io.Copy(dst, src); err != nil {
		t.Fatal(err)
	}
	dst.Close()
	if err = os.WriteFile(filepath.Join(dir, "persona-extension.json"), []byte(sample), 0600); err != nil {
		t.Fatal(err)
	}
	return dir
}

func TestExtensionChild(t *testing.T) {
	if os.Args[len(os.Args)-1] != "child" {
		return
	}
	dec := json.NewDecoder(os.Stdin)
	enc := json.NewEncoder(os.Stdout)
	for {
		var req frame
		if err := dec.Decode(&req); err != nil {
			os.Exit(0)
		}
		var answer any
		switch req.Method {
		case "manifest":
			answer = json.RawMessage(sample)
		case "initialize":
			var init struct {
				Protocol int
				Active   map[string][]string
				Config   map[string]string
			}
			json.Unmarshal(req.Params, &init)
			if os.Getenv("LIFEAGENT_TEST_FORBIDDEN") != "" || init.Protocol != 1 || len(init.Active) != 1 || init.Active["connectors"][0] != "demo" {
				os.Exit(2)
			}
			if init.Config["bad"] == "true" {
				init.Protocol++
			}
			enc.Encode(map[string]any{"id": "p1", "method": "channel.receive", "params": map[string]string{"contribution": "demo"}})
			var rejected frame
			if dec.Decode(&rejected) != nil || rejected.Error == nil || rejected.Error.Code != "permission_denied" {
				os.Exit(3)
			}
			answer = InitializeResult{ID: "example", Version: "1", Protocol: init.Protocol}
		case "ping":
			answer = struct{}{}
		case "connector.status":
			answer = ConnectorStatus{State: "ok"}
		case "connector.tools.list":
			answer = ConnectorTools{Tools: []ConnectorTool{{Name: "demo_read"}}}
		case "connector.tools.call":
			answer = ConnectorCallResult{Text: "success"}
		case "connector.archive.changes":
			var arg ConnectorChangesParams
			json.Unmarshal(req.Params, &arg)
			if arg.Cursor == "" {
				answer = ConnectorChangesResult{Next: "ready:1", More: true}
			} else if arg.Cursor == "ready:1" {
				answer = ConnectorChangesResult{Batches: []ConnectorChatBatch{{Chat: &ConnectorArchiveChat{ID: "c", Name: "Chat", Kind: "dm"}, Messages: []ConnectorArchiveMessage{{ID: "m", Text: "test", At: time.Now()}}}}, Next: "2"}
			} else {
				answer = ConnectorChangesResult{Next: arg.Cursor}
			}
		default:
			os.Exit(4)
		}
		enc.Encode(map[string]any{"id": req.ID, "result": answer})
	}
}

func TestHost(t *testing.T) {
	t.Setenv("LIFEAGENT_TEST_FORBIDDEN", "do-not-inherit")
	dir := fixture(t)
	cfg := Config{Enabled: true, Dir: dir}
	ctx := t.Context()
	data := t.TempDir()
	if items, err := Load([]Config{{Dir: "nonexistent"}}, "", data); err != nil || len(items) != 0 {
		t.Fatal("disabled")
	}
	if _, err := Load([]Config{cfg, cfg}, "", data); err == nil {
		t.Fatal("duplicate source")
	}
	if _, err := Inspect(Config{Dir: dir, Connector: "wrong"}); err == nil {
		t.Fatal("unknown connector")
	}
	var out bytes.Buffer
	if err := Command(ctx, []string{"tool", dir, "demo_read", "{}"}, &out); err != nil || !strings.Contains(out.String(), "success") {
		t.Fatal(err, out.String())
	}
	if err := Command(ctx, []string{"tool", dir, "actions.do", "{}"}, io.Discard); err == nil {
		t.Fatal("unknown tool")
	}
	if err := Command(ctx, []string{"check", "-settings", `{"bad":"true"}`, dir}, io.Discard); err == nil {
		t.Fatal("bad handshake")
	}
	if err := os.WriteFile(filepath.Join(dir, "persona-extension.json"), []byte(strings.Replace(sample, `"version":"1"`, `"version":"2"`, 1)), 0600); err != nil {
		t.Fatal(err)
	}
	if err := Command(ctx, []string{"check", dir}, io.Discard); err == nil {
		t.Fatal("identity mismatch")
	}
}

func TestArchiveRestart(t *testing.T) {
	dir, db := fixture(t), database(t)
	list, err := Load([]Config{{Enabled: true, Dir: dir}}, "", t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	a := list[0]
	for round := 0; round < 2; round++ {
		ctx, cancel := context.WithTimeout(t.Context(), 8*time.Second)
		done := make(chan error, 1)
		ready := make(chan struct{}, 1)
		var st *connector.Status
		st = connector.NewStatus(a, func() {
			if st.Snapshot().State == model.StateOK {
				select {
				case ready <- struct{}{}:
				default:
				}
			}
		})
		go func() { done <- a.Run(ctx, db, st) }()
		select {
		case <-ready:
		case <-ctx.Done():
			cancel()
			t.Fatal(st.Snapshot())
		}
		cancel()
		select {
		case <-done:
		case <-time.After(4 * time.Second):
			t.Fatal("process did not exit")
		}
		if c, err := db.Cursor(t.Context(), a.ID(), "archive.changes"); err != nil || c != "ready:2" {
			t.Fatal(c, err)
		}
		rows, err := db.Inbox(t.Context(), "all", nil, time.Time{}, "", 10)
		if err != nil || len(rows) != 1 || rows[0].Source != a.ID() {
			t.Fatal(rows, err)
		}
		msgs, err := db.ListMessages(t.Context(), rows[0].ID, time.Time{}, 10)
		if err != nil || len(msgs) != 1 {
			t.Fatal(msgs, err)
		}
	}
}

func TestRejectPackageEscape(t *testing.T) {
	dir := t.TempDir()
	for _, name := range []string{"../escape", "/bin/sh", "link"} {
		if name == "link" {
			if err := os.Symlink("/bin/sh", filepath.Join(dir, "link")); err != nil {
				t.Fatal(err)
			}
		}
		p := Package{dir: dir, runtime: Runtime{Command: json.RawMessage(fmt.Sprintf("%q", name))}}
		if _, err := p.executable(); err == nil {
			t.Fatal("accepted", name)
		}
	}
}

func TestInspectUnsupportedPoints(t *testing.T) {
	dir := t.TempDir()
	const ui = `{"manifest_version":1,"id":"view","version":"1","contributes":{"ui":[{"id":"view"}]}}`
	if err := os.WriteFile(filepath.Join(dir, "persona-extension.json"), []byte(ui), 0600); err != nil {
		t.Fatal(err)
	}
	var out bytes.Buffer
	if err := Command(t.Context(), []string{"inspect", dir}, &out); err != nil {
		t.Fatal(err)
	}
	var report Report
	if json.Unmarshal(out.Bytes(), &report) != nil || len(report.Contributions) != 1 || report.Contributions[0] != "ui" || len(report.Supported) != 0 || report.Executable {
		t.Fatal(out.String())
	}
	if _, err := Load([]Config{{Enabled: true, Dir: dir}}, "", t.TempDir()); err == nil {
		t.Fatal("registered non-connector")
	}
}
