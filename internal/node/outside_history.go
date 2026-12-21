package node

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"log/slog"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"time"

	"github.com/yintamaa/life-agent/pkg/agent"
)

// Keep each runtime's history separate from the live limit. Native files are
// authoritative: the index can be rebuilt after a crash, even on first install.
const historyPerRuntime = 200

type outsideHistory struct {
	children  map[string]OutsideChild
	path      string
	saved     []byte
	entries   map[string]historyEntry // keyed by locally discovered path, never an input to Open
	refreshed time.Time
}

type historyEntry struct {
	ID, Cwd, Where, Title string
	StartedAt, UpdatedAt  time.Time
	Size                  int64
	CodexOriginChecked    bool `json:",omitempty"`
}

func (s *outsideScanner) withHistory(ctx context.Context, out []OutsideSession, files map[string]outsideFile) []OutsideSession {
	h := s.history
	if h.entries == nil {
		h.saved, _ = os.ReadFile(h.path)
		if json.Unmarshal(h.saved, &h.entries) != nil {
			h.entries = nil
		}
	}
	// Rescan immediately when a previously live process exits. Other files
	// created between polls (including brief sessions) are picked up once a minute.
	refresh := time.Since(h.refreshed) >= time.Minute
	for id, f := range s.files {
		if _, ok := files[id]; !ok && !f.stopped {
			refresh = true
		}
	}
	if refresh && !s.refreshHistory(ctx) {
		return out
	}
	// A live name may exist only in the process registry. Remember it before
	// shutdown, without copying text, tool arguments, approvals or running state.
	for _, o := range out {
		if o.Runtime == "agy" {
			continue
		}
		p := files[o.ID].path
		if p == "" {
			continue
		}
		var e historyEntry
		fi, err := os.Lstat(p)
		if err != nil || !fi.Mode().IsRegular() {
			continue
		}
		e.Size, e.UpdatedAt = fi.Size(), fi.ModTime()
		e.ID, e.Cwd, e.Where, e.Title, e.StartedAt = o.ID, o.Cwd, o.Where, o.Title, o.StartedAt
		e.CodexOriginChecked = o.Runtime == "codex"
		h.entries[p] = e
	}
	h.persist()
	firstStopped := len(out)
	for p, e := range h.entries {
		if _, live := files[e.ID]; live {
			continue
		}
		prefix, id, ok := strings.Cut(e.ID, ":")
		if !ok || !ValidOutsideID(id) || strings.HasPrefix(id, "-") || !filepath.IsAbs(e.Cwd) {
			continue
		}
		o := OutsideSession{ID: e.ID, SessionID: id, Cwd: e.Cwd, Where: e.Where, Title: e.Title, StartedAt: e.StartedAt, UpdatedAt: e.UpdatedAt, State: OutsideStopped}
		switch prefix {
		case "codex":
			if s.heldErr || !strings.HasSuffix(p, "-"+id+".jsonl") {
				continue
			}
			o.Runtime = "codex"
		case "claude":
			if filepath.Base(p) != id+".jsonl" {
				continue
			}
			o.Runtime = "claude-code"
		default:
			continue
		}
		if o.Title == "" {
			o.Title = filepath.Base(o.Cwd) + " · " + id[len(id)-6:]
		}
		files[o.ID] = outsideFile{path: p, runtime: o.Runtime, stopped: true}
		out = append(out, o)
	}
	stopped := out[firstStopped:]
	sort.Slice(stopped, func(i, j int) bool {
		if stopped[i].UpdatedAt.Equal(stopped[j].UpdatedAt) {
			return stopped[i].ID < stopped[j].ID
		}
		return stopped[i].UpdatedAt.After(stopped[j].UpdatedAt)
	})
	return out
}

func (s *outsideScanner) refreshHistory(ctx context.Context) bool {
	h := s.history
	next := map[string]historyEntry{}
	children := map[string]OutsideChild{}
	titles := s.codexTitles()
	for _, spec := range []struct{ pattern, runtime string }{
		{filepath.Join(s.claudeDir, "projects", "*", "*.jsonl"), "claude-code"},
		{filepath.Join(s.codexDir, "sessions", "*", "*", "*", "rollout-*.jsonl"), "codex"},
	} {
		paths, _ := filepath.Glob(spec.pattern)
		type candidate struct {
			path string
			info os.FileInfo
		}
		var candidates []candidate
		for _, p := range paths {
			fi, err := os.Lstat(p)
			if err == nil && fi.Mode().IsRegular() && fi.Size() > 0 {
				candidates = append(candidates, candidate{p, fi})
			}
		}
		sort.SliceStable(candidates, func(i, j int) bool { return candidates[i].info.ModTime().After(candidates[j].info.ModTime()) })
		seen := map[string]bool{}
		for _, c := range candidates {
			if ctx.Err() != nil {
				return false
			}
			e, ok := h.entries[c.path]
			if !ok || spec.runtime == "codex" && !e.CodexOriginChecked || e.Size != c.info.Size() || !e.UpdatedAt.Equal(c.info.ModTime()) {
				prev := e
				e = readHistoryEntry(c.path, spec.runtime)
				if prev.ID == e.ID && e.Title == "" {
					e.Title = prev.Title
				}
				e.Size, e.UpdatedAt = c.info.Size(), c.info.ModTime()
			}
			if e.ID == "" || seen[e.ID] {
				if e.ID == "" && spec.runtime == "codex" && len(children) < historyPerRuntime {
					if child, ok := readCodexChild(c.path, false); ok {
						children[child.ID] = child
					}
				}
				continue
			}
			if id, ok := strings.CutPrefix(e.ID, "codex:"); ok && titles[id] != "" {
				e.Title = clipText(titles[id], 80)
			}
			next[c.path] = e
			seen[e.ID] = true
			if len(seen) >= historyPerRuntime {
				break
			}
		}
	}
	h.entries, h.children, h.refreshed = next, children, time.Now()
	return true
}

func readHistoryEntry(path, runtime string) historyEntry {
	if runtime == "codex" {
		m, ok := readCodexMeta(path)
		if !ok || !ValidOutsideID(m.ID) || !strings.HasSuffix(path, "-"+m.ID+".jsonl") || !filepath.IsAbs(m.Cwd) {
			return historyEntry{}
		}
		return historyEntry{ID: "codex:" + m.ID, Cwd: m.Cwd, Where: codexWhere(m), StartedAt: m.Timestamp, CodexOriginChecked: true}
	}
	id := strings.TrimSuffix(filepath.Base(path), ".jsonl")
	if !ValidOutsideID(id) {
		return historyEntry{}
	}
	f, err := os.Open(path)
	if err != nil {
		return historyEntry{}
	}
	defer f.Close()
	var e historyEntry
	_ = eachLine(io.LimitReader(f, maxLine), func(_ int64, line []byte) bool {
		var m struct {
			Type, SessionID, Entrypoint, Cwd string
			Timestamp                        time.Time
			IsSidechain                      bool
		}
		if json.Unmarshal(line, &m) != nil || m.Type != "user" || m.SessionID != id || !filepath.IsAbs(m.Cwd) {
			return true
		}
		if m.IsSidechain || strings.HasPrefix(m.Entrypoint, "sdk") {
			return false
		}
		e = historyEntry{ID: "claude:" + id, Cwd: m.Cwd, Where: claudeWhere(claudeEntry{Entrypoint: m.Entrypoint}), StartedAt: m.Timestamp}
		return false
	})
	if e.ID != "" {
		var sum outsideSum
		if info, err := f.Stat(); err == nil {
			sum.off = max(0, info.Size()-(64<<10))
			sum.aligned = sum.off == 0
			sum.read(path, agent.ParseClaudeTranscript)
			e.Title = sum.title
		}
	}
	return e
}

func (h *outsideHistory) persist() {
	b, err := json.Marshal(h.entries)
	if err != nil || bytes.Equal(b, h.saved) {
		return
	}
	if err := writeHistory(h.path, b); err != nil {
		slog.Warn("save outside session index", "err", err)
		return
	}
	h.saved = b
}

func writeHistory(path string, b []byte) error {
	dir := filepath.Dir(path)
	if err := os.MkdirAll(dir, 0700); err != nil {
		return err
	}
	f, err := os.CreateTemp(dir, ".outside-*")
	if err != nil {
		return err
	}
	defer os.Remove(f.Name())
	if _, err = f.Write(b); err == nil {
		err = f.Sync()
	}
	closeErr := f.Close()
	if err != nil {
		return err
	}
	if closeErr != nil {
		return closeErr
	}
	return os.Rename(f.Name(), path)
}
