package api

import (
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"net/url"
	"regexp"
	"strings"
	"time"

	"github.com/yintamaa/life-agent/internal/store"
)

func studioBody(w http.ResponseWriter, r *http.Request, v any) bool {
	if r.Header.Get("X-Lifeagent-Admin") != "1" {
		writeErr(w, 403, "请从应用内操作")
		return false
	}
	raw, err := io.ReadAll(http.MaxBytesReader(w, r.Body, 64<<10))
	if err != nil || json.Unmarshal(raw, v) != nil {
		writeErr(w, 400, "提交内容无效或过长")
		return false
	}
	return true
}
func (s *Server) registerStudio(mux *http.ServeMux) {
	s.registerLibrary(mux)
	s.registerDelivery(mux)
	mux.HandleFunc("GET /api/knowledge", func(w http.ResponseWriter, r *http.Request) {
		ctx := r.Context()
		q := r.URL.Query()
		state := q.Get("state")
		if state == "" {
			state = "active"
		}
		list, err := s.Store.ListKnowledge(ctx, store.KnowledgeFilter{
			State: state, Query: q.Get("q"), ID: q.Get("item"), PersonalPreferences: q.Get("tab") == "preferences",
		})
		if err != nil {
			writeErr(w, 500, err.Error())
			return
		}
		last, err := s.Store.LastReview(ctx)
		if err != nil {
			writeErr(w, 500, err.Error())
			return
		}
		learning, err := s.Store.Learning(ctx)
		if err != nil {
			writeErr(w, 500, err.Error())
			return
		}
		handoff, _ := s.Store.Cursor(ctx, "knowledge", "handoff")
		w.Header().Set("Cache-Control", "no-store")
		auto, _ := s.Store.Cursor(ctx, "knowledge", "digest")
		digest, _ := s.Store.LastDigest(ctx)
		result := map[string]any{"learning": learning, "digest": digest, "auto": auto == "yes", "items": list, "last": last, "handoff": handoff == "yes"}
		if state == "active" && q.Get("activity") == "1" {
			if activity, err := s.Store.RecentMemory(ctx, list, time.Now()); err == nil {
				result["activity"] = activity
			}
		}
		writeJSON(w, result)
	})
	mux.HandleFunc("POST /api/knowledge/{action}", func(w http.ResponseWriter, r *http.Request) {
		var k store.Knowledge
		if !studioBody(w, r, &k) {
			return
		}
		ctx := r.Context()
		var out any
		var err error
		switch r.PathValue("action") {
		case "save":
			out, err = s.Store.SaveKnowledge(ctx, k)
		case "restore":
			err = s.Store.RestoreMemory(ctx, k.ID, k.Updated)
		case "undo":
			err = s.Store.UndoMemory(ctx, k.ID, k.Updated)
		case "delete":
			err = s.Store.DeleteKnowledge(ctx, k.ID, k.Updated)
		case "review":
			out, err = s.Store.ReviewMemory(ctx, time.Now())
		case "distill":
			if !s.workOK(w) {
				return
			}
			out, err = s.Work.StartDigest(ctx, time.Now())
		case "handoff", "digest", "learning":
			if k.State != "yes" && k.State != "no" {
				writeErr(w, 400, "选项无效")
				return
			}
			if r.PathValue("action") == "learning" {
				err = s.Store.SetLearning(ctx, k.State == "yes")
			} else {
				err = s.Store.SetCursor(ctx, "knowledge", r.PathValue("action"), k.State)
			}
		default:
			writeErr(w, 404, "无此操作")
			return
		}
		if err != nil {
			writeErr(w, 400, err.Error())
			return
		}
		s.Notify("knowledge")
		writeJSON(w, out)
	})
	mux.HandleFunc("GET /api/dev", func(w http.ResponseWriter, r *http.Request) {
		ds, err := s.Store.DevSources(r.Context())
		if err != nil {
			writeErr(w, 500, err.Error())
			return
		}
		es, err := s.Store.DevEvents(r.Context(), false)
		if err != nil {
			writeErr(w, 500, err.Error())
			return
		}
		w.Header().Set("Cache-Control", "no-store")
		writeJSON(w, map[string]any{"sources": ds, "events": es})
	})
	mux.HandleFunc("POST /api/dev/sources", workbenchManagement(s.saveDev))
	mux.HandleFunc("POST /api/dev/manual", func(w http.ResponseWriter, r *http.Request) {
		var e store.DevEvent
		if !studioBody(w, r, &e) {
			return
		}
		d, ok := s.devSource(r.Context(), e.Repo)
		if !ok || d.Paused {
			writeErr(w, 400, "请先启用对应仓库")
			return
		}
		s.addDev(w, r, e, e.ID)
	})
	mux.HandleFunc("POST /api/dev/events/{id}", func(w http.ResponseWriter, r *http.Request) {
		var in struct{ Action, Target string }
		if !studioBody(w, r, &in) || !s.workOK(w) {
			return
		}
		if err := s.Work.DevAction(r.Context(), r.PathValue("id"), in.Action, in.Target); err != nil {
			writeErr(w, 400, err.Error())
			return
		}
		writeJSON(w, true)
	})
	mux.HandleFunc("POST /api/dev/hooks/{owner}/{repo}", s.devHook)
}

var repoPattern = regexp.MustCompile(`^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,99}/[a-zA-Z0-9_][a-zA-Z0-9_.-]{0,99}$`)

func (s *Server) saveDev(w http.ResponseWriter, r *http.Request) {
	var in struct {
		store.DevSource
		Rotate bool `json:"rotate"`
	}
	if !studioBody(w, r, &in) {
		return
	}
	in.Repo = strings.TrimSpace(in.Repo)
	if !repoPattern.MatchString(in.Repo) {
		writeErr(w, 400, "仓库格式为 owner/repo")
		return
	}
	switch in.Mode {
	case "notify":
		in.Agent = ""
	case "advise", "agent":
		if !s.workOK(w) {
			return
		}
		found := false
		for _, p := range s.Work.Agents(r.Context()) {
			if p.Name == in.Agent && (p.Runtime == "claude-code" || p.Runtime == "codex") {
				found = true
			}
		}
		if !found {
			writeErr(w, 400, "请选择 Claude 或 Codex 预设")
			return
		}
	default:
		writeErr(w, 400, "未知处理方式")
		return
	}
	key, err := s.Store.SaveDevSource(r.Context(), in.DevSource, in.Rotate)
	if err != nil {
		writeErr(w, 500, err.Error())
		return
	}
	writeJSON(w, map[string]string{"secret": key})
}

func (s *Server) devSource(ctx context.Context, repo string) (store.DevSource, bool) {
	ds, _ := s.Store.DevSources(ctx)
	for _, d := range ds {
		if d.Repo == repo {
			return d, true
		}
	}
	return store.DevSource{}, false
}

func (s *Server) devHook(w http.ResponseWriter, r *http.Request) {
	raw, err := io.ReadAll(http.MaxBytesReader(w, r.Body, 2<<20))
	if err != nil {
		writeErr(w, 413, "事件过大")
		return
	}
	repo := r.PathValue("owner") + "/" + r.PathValue("repo")
	d, ok := s.devSource(r.Context(), repo)
	mac := hmac.New(sha256.New, []byte(d.Secret))
	mac.Write(raw)
	if !ok || d.Secret == "" || !hmac.Equal([]byte("sha256="+hex.EncodeToString(mac.Sum(nil))), []byte(r.Header.Get("X-Hub-Signature-256"))) {
		writeErr(w, 403, "签名无效")
		return
	}
	if d.Paused {
		writeJSON(w, map[string]bool{"paused": true})
		return
	}
	var e store.DevEvent
	delivery := ""
	if kind := r.Header.Get("X-GitHub-Event"); kind != "" {
		if kind == "ping" {
			writeJSON(w, true)
			return
		}
		e, err = parseGitEvent(kind, raw)
		if errors.Is(err, errSkipDev) {
			writeJSON(w, true)
			return
		}
		delivery = fmt.Sprintf("%x", sha256.Sum256(raw))
	} else {
		err = json.Unmarshal(raw, &e)
		delivery = e.ID
	}
	if err != nil || !strings.EqualFold(e.Repo, repo) {
		writeErr(w, 400, "事件或仓库不匹配")
		return
	}
	e.Repo = repo
	s.addDev(w, r, e, delivery)
}

func (s *Server) addDev(w http.ResponseWriter, r *http.Request, e store.DevEvent, id string) {
	added, err := s.ingestDev(r.Context(), e, id)
	if err != nil {
		writeErr(w, 400, err.Error())
		return
	}
	writeJSON(w, map[string]bool{"added": added})
}
func (s *Server) ingestDev(ctx context.Context, e store.DevEvent, id string) (bool, error) {
	switch e.Kind {
	case "pr", "mr", "ci", "mention", "issue", "alert", "release":
	default:
		return false, errors.New("事件类型不支持")
	}
	e.Thread = strings.TrimSpace(e.Thread)
	e.Title = strings.TrimSpace(e.Title)
	if strings.TrimSpace(id) == "" || len(id) > 256 || e.Thread == "" || len(e.Thread) > 200 || e.Title == "" || len(e.Title) > 1024 || len(e.Detail) > 16000 || len(e.URL) > 2000 {
		return false, errors.New("事件 ID、主题和标题必填，请检查长度")
	}
	if e.URL != "" {
		u, err := url.Parse(e.URL)
		if err != nil || u.Scheme != "https" || u.Host == "" || u.User != nil {
			return false, errors.New("请使用 HTTPS 链接")
		}
	}
	e.ID = fmt.Sprintf("%x", sha256.Sum256([]byte(e.Repo+"\x00"+id)))
	return s.Store.AddDevEvent(ctx, e)
}

func (s *Server) RunStudio(ctx context.Context) {
	go s.pollLoop(ctx)
	go s.libraryLoop(ctx)
	tick := time.NewTicker(5 * time.Second)
	defer tick.Stop()
	var checked time.Time
	for {
		select {
		case <-ctx.Done():
			return
		case now := <-tick.C:
			if now.Sub(checked) >= time.Minute {
				if err := s.Work.Nightly(ctx, now); err != nil {
					slog.Warn("memory review", "err", err)
				}
				checked = now
			}
			if err := s.Work.CollectDigest(ctx); err != nil {
				slog.Warn("digest collection", "err", err)
			}
			s.Work.DispatchDev(ctx)
		}
	}
}
