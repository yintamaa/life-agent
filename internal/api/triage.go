package api

import (
	"context"
	"log/slog"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"github.com/yintamaa/life-agent/internal/extension"
	"github.com/yintamaa/life-agent/internal/model"
	"github.com/yintamaa/life-agent/internal/triage"
)

type inboxModel struct {
	mu       sync.Mutex
	classify func(context.Context, []triage.Input) (map[int]triage.Result, error)
	cancel   context.CancelFunc
	wake     chan struct{}
}

// RunInboxTriage is restricted to the local node's configured Codex executable.
// A single worker batches conversations; missing CLI or disabled setting is rules-only.
func (s *Server) RunInboxTriage(ctx context.Context, path, model string) {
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
	s.inbox.classify = func(ctx context.Context, items []triage.Input) (map[int]triage.Result, error) {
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

func (s *Server) triageSettings(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	s.inbox.mu.Lock()
	defer s.inbox.mu.Unlock()
	enabled, err := s.Store.Cursor(ctx, "inbox", "ai")
	if err != nil {
		writeErr(w, 500, "分拣设置读取失败")
		return
	}
	available := s.inbox.classify != nil
	if r.Method == "POST" {
		var form struct {
			Enabled *bool `json:"enabled"`
		}
		if !studioBody(w, r, &form) {
			return
		}
		if form.Enabled == nil {
			writeErr(w, 400, "请选择分拣方式")
			return
		}
		enabled = "no"
		if *form.Enabled {
			if !available {
				writeErr(w, 400, "本机 Codex 不可用")
				return
			}
			enabled = "yes"
		}
		if err := s.Store.SetCursor(ctx, "inbox", "ai", enabled); err != nil {
			writeErr(w, 500, "分拣设置保存失败")
			return
		}
		if enabled == "no" && s.inbox.cancel != nil {
			s.inbox.cancel()
		}
		if enabled == "yes" {
			select {
			case s.inbox.wake <- struct{}{}:
			default:
			}
		}
	}
	w.Header().Set("Cache-Control", "no-store")
	writeJSON(w, map[string]bool{"enabled": enabled == "yes", "available": available, "editable": directLocalRequest(r)})
}

func (s *Server) triageOnce(ctx context.Context) {
	if st := s.Statuses[extension.LarkxSource]; st != nil {
		if state := st.Snapshot().State; state != model.StateOK && state != model.StateSyncing {
			return
		}
	}
	s.inbox.mu.Lock()
	enabled, err := s.Store.Cursor(ctx, "inbox", "ai")
	if err != nil || enabled != "yes" || s.inbox.classify == nil {
		s.inbox.mu.Unlock()
		return
	}
	child, cancel := context.WithTimeout(ctx, 75*time.Second)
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
	results, err := s.inbox.classify(child, inputs)
	if err != nil {
		results = nil
	}
	s.inbox.mu.Lock()
	defer s.inbox.mu.Unlock()
	if child.Err() == context.Canceled {
		return
	}
	if err := s.Store.FinishTriage(ctx, extension.LarkxSource, batch, results, time.Now()); err != nil {
		slog.Warn("inbox: cannot save triage batch", "err", err)
	}
}
