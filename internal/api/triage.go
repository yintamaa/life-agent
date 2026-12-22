package api

import (
	"context"
	"encoding/json"
	"log/slog"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"github.com/yintamaa/life-agent/internal/extension"
	"github.com/yintamaa/life-agent/internal/node"
	"github.com/yintamaa/life-agent/internal/triage"
	"github.com/yintamaa/life-agent/internal/work"
	model "github.com/yintamaa/life-agent/pkg/channel"
)

type inboxModel struct {
	mu           sync.Mutex
	defaultModel string
	local        func(context.Context, string) node.ModelCatalog
	classify     func(context.Context, string, []triage.Input) (map[int]triage.Result, error)
	cancel       context.CancelFunc
	wake         chan struct{}
}

// RunInboxTriage is restricted to the local node's configured Codex executable.
// A single worker batches conversations; missing CLI or disabled setting is rules-only.
func (s *Server) RunInboxTriage(ctx context.Context, local func(context.Context, string) node.ModelCatalog, path, defaultModel string) {
	if path == "" {
		path = "codex"
	}
	if strings.HasPrefix(path, "~/") {
		home, err := os.UserHomeDir()
		if err != nil {
			return
		}
		path = filepath.Join(home, path[2:])
	}
	path, err := exec.LookPath(path)
	if err != nil {
		return
	}
	path, err = filepath.Abs(path)
	if err != nil {
		return
	}
	s.inbox.local = local
	s.inbox.defaultModel = defaultModel
	s.inbox.classify = func(ctx context.Context, model string, items []triage.Input) (map[int]triage.Result, error) {
		return triage.ClassifyBatch(ctx, path, model, items)
	}
	s.inbox.wake = make(chan struct{}, 1)
	go func() {
		timer := time.NewTimer(15 * time.Second)
		defer timer.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-s.inbox.wake:
			case <-timer.C:
			}
			s.triageOnce(ctx)
			timer.Reset(2 * time.Minute)
		}
	}()
}

type triagePreferences struct {
	Enabled bool   `json:"enabled"`
	Model   string `json:"model"`
}

// Read old toggle-only settings without enabling the classifier on upgrade.
func (s *Server) triagePreferences(ctx context.Context) (triagePreferences, error) {
	value, err := s.Store.Cursor(ctx, "inbox", "ai")
	var prefs triagePreferences
	switch value {
	case "", "no", "yes":
		prefs.Enabled = value == "yes"
	default:
		if err == nil {
			err = json.Unmarshal([]byte(value), &prefs)
		}
	}
	return prefs, err
}

// Keep the native probe separate so settings, especially turning off, never wait
// for the catalog. The classifier ignores CLI config.toml, including its default.
func (s *Server) triageModels(w http.ResponseWriter, r *http.Request) {
	var options []node.ModelOption
	if s.inbox.local != nil {
		options = s.inbox.local(r.Context(), "codex").Models
	}
	writeJSON(w, node.ModelCatalog{Models: options, Default: s.inbox.defaultModel})
}

func (s *Server) triageSettings(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	var form struct {
		Enabled *bool   `json:"enabled"`
		Model   *string `json:"model"`
	}
	if r.Method == "POST" {
		if !studioBody(w, r, &form) {
			return
		}
		if form.Enabled == nil && form.Model == nil {
			writeErr(w, 400, "请选择分拣方式或模型")
			return
		}
		if form.Model != nil {
			*form.Model = strings.TrimSpace(*form.Model)
			if !work.ValidModelID(*form.Model) {
				writeErr(w, 400, "模型 ID 格式不正确")
				return
			}
		}
	}
	s.inbox.mu.Lock()
	defer s.inbox.mu.Unlock()
	prefs, err := s.triagePreferences(ctx)
	if err != nil {
		writeErr(w, 500, "分拣设置读取失败")
		return
	}
	available := s.inbox.classify != nil
	next := prefs
	if form.Enabled != nil {
		if *form.Enabled && !available {
			writeErr(w, 400, "本机 Codex 不可用")
			return
		}
		next.Enabled = *form.Enabled
	}
	if form.Model != nil {
		next.Model = *form.Model
	}
	if next != prefs {
		raw, _ := json.Marshal(next)
		if err := s.Store.SetCursor(ctx, "inbox", "ai", string(raw)); err != nil {
			writeErr(w, 500, "分拣设置保存失败")
			return
		}
		if s.inbox.cancel != nil {
			s.inbox.cancel()
		}
		if next.Enabled {
			select {
			case s.inbox.wake <- struct{}{}:
			default:
			}
		}
	}
	w.Header().Set("Cache-Control", "no-store")
	writeJSON(w, map[string]any{"enabled": next.Enabled, "model": next.Model, "available": available, "editable": canManage(r)})
}

func (s *Server) triageOnce(ctx context.Context) {
	if st := s.Statuses[extension.LarkxSource]; st != nil {
		if state := st.Snapshot().State; state != model.StateOK && state != model.StateSyncing {
			return
		}
	}
	s.inbox.mu.Lock()
	prefs, err := s.triagePreferences(ctx)
	if err != nil || !prefs.Enabled || s.inbox.classify == nil {
		s.inbox.mu.Unlock()
		return
	}
	run, cancel := context.WithCancel(ctx)
	child, timeout := context.WithTimeout(run, 75*time.Second)
	defer timeout()
	s.inbox.cancel = cancel
	s.inbox.mu.Unlock()
	defer func() {
		cancel()
		s.inbox.mu.Lock()
		s.inbox.cancel = nil
		s.inbox.mu.Unlock()
	}()
	batch, err := s.Store.TriageBatch(child, extension.LarkxSource, time.Now())
	if err != nil {
		slog.Warn("inbox: cannot load triage batch", "err", err)
		return
	}
	if len(batch) == 0 {
		return
	}
	inputs := make([]triage.Input, len(batch))
	for i, b := range batch {
		inputs[i] = b.Input
	}
	selected := prefs.Model
	if selected == "" {
		selected = s.inbox.defaultModel
	}
	results, err := s.inbox.classify(child, selected, inputs)
	if err != nil {
		results = nil
	}
	s.inbox.mu.Lock()
	defer s.inbox.mu.Unlock()
	if run.Err() != nil {
		return
	}
	if err := s.Store.FinishTriage(ctx, extension.LarkxSource, batch, results, time.Now()); err != nil {
		slog.Warn("inbox: cannot save triage batch", "err", err)
	}
}
