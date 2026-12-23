package node

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"net/url"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"time"

	"github.com/yintamaa/life-agent/internal/node/agyterminal"
	"github.com/yintamaa/life-agent/pkg/agent"
)

// agy maintains its own persistent index. Never open its OAuth files or the
// per-conversation protobuf databases. Only read visible transcript events.
type agyMeta struct {
	Title, Cwd string
	Updated    time.Time
}

func agyWorkspace(raw string) string {
	var paths []string
	if json.Unmarshal([]byte(raw), &paths) != nil || len(paths) != 1 {
		return ""
	}
	u, err := url.Parse(paths[0])
	if err != nil || u.Scheme != "file" || u.Host != "" || !filepath.IsAbs(u.Path) {
		return ""
	}
	return filepath.Clean(u.Path)
}

func agyMetadata(ctx context.Context, dir string) map[string]agyMeta {
	out := map[string]agyMeta{}
	path := filepath.Join(dir, "conversation_summaries.db")
	if !fileExists(path) {
		return out
	}
	u := url.URL{Scheme: "file", Path: path, RawQuery: "mode=ro"}
	db, err := sql.Open("sqlite", u.String())
	if err != nil {
		return out
	}
	defer db.Close()
	rows, err := db.QueryContext(ctx, `SELECT conversation_id,title,workspace_uris,last_modified_time
 FROM conversation_summaries WHERE coalesce(parent_conversation_id,'')='' AND coalesce(nesting_depth,0)=0
 ORDER BY last_modified_time DESC LIMIT 1000`)
	if err != nil {
		return out
	}
	defer rows.Close()
	for rows.Next() {
		var id, title, uris, updated string
		if rows.Scan(&id, &title, &uris, &updated) != nil || !agent.ValidAgyID(id) {
			continue
		}
		at, _ := time.Parse(time.RFC3339Nano, updated)
		if at.IsZero() {
			at, _ = time.Parse("2006-01-02 15:04:05.999999999Z07:00", updated)
		}
		out[id] = agyMeta{Title: clipText(title, 80), Cwd: agyWorkspace(uris), Updated: at}
	}
	var cache struct {
		Conversations map[string]struct {
			Summary  string
			Internal bool `json:"is_internal"`
		}
	}
	if b, err := os.ReadFile(filepath.Join(dir, "cache", "conversation_metadata.json")); err == nil && json.Unmarshal(b, &cache) == nil {
		for id, c := range cache.Conversations {
			if c.Internal {
				delete(out, id)
				continue
			}
			if m, ok := out[id]; ok && m.Title == "" {
				m.Title = clipText(c.Summary, 80)
				out[id] = m
			}
		}
	}
	return out
}

// An old presence file alone survives crashes. Only an open one counts.
func (s *outsideScanner) scanAgy(ctx context.Context, files map[string]outsideFile, observed map[string]*joinedSession) (live, stopped []OutsideSession) {
	if s.agyDir == "" {
		return
	}
	meta := agyMetadata(ctx, s.agyDir)
	var locks []string
	for id := range meta {
		p := filepath.Join(s.agyDir, "presence", id+".lock")
		if fileExists(p) {
			locks = append(locks, p)
		}
		// ACP can keep the conversation database open without a terminal presence lock.
		if db := filepath.Join(s.agyDir, "conversations", id+".db"); fileExists(db) {
			locks = append(locks, db)
		}
	}
	var held map[string]int
	if len(locks) > 0 {
		var err error
		held, err = s.held(ctx, locks, 0)
		if err != nil {
			return nil, nil
		}
	}
	for id, m := range meta {
		j := observed["agy:"+id]
		ours := j != nil && j.agy != nil
		if ours {
			select {
			case <-j.done:
				ours = false
			default:
			}
		}
		active := ours || held[id+".lock"] > 0 || held[id+".db"] > 0
		if !active && s.history == nil {
			continue
		}
		if !fileExists(filepath.Join(s.agyDir, "conversations", id+".db")) {
			continue
		}
		p := filepath.Join(s.agyDir, "brain", id, ".system_generated", "logs", "transcript.jsonl")
		fi, err := os.Lstat(p)
		if err != nil || !fi.Mode().IsRegular() || fi.Size() == 0 {
			continue
		}
		o := OutsideSession{ID: "agy:" + id, SessionID: id, Runtime: "agy", Cwd: m.Cwd, Where: "终端", Title: m.Title, UpdatedAt: m.Updated, State: OutsideStopped}
		if fi.ModTime().After(o.UpdatedAt) {
			o.UpdatedAt = fi.ModTime()
		}
		if o.Title == "" {
			o.Title = "Antigravity · " + id[len(id)-6:]
		}
		if active {
			o.State = OutsideIdle
			s.apply(&o, p, agent.ParseAgyTranscript)
			if ours {
				o.Where = "agy ACP"
				o.Control = controlFor(agyChannel)
			} else if s.control && held[id+".lock"] > 0 && m.Cwd != "" {
				if pid, path := s.agyTerminal(ctx, id); path != "" {
					o.PID, o.peer, o.Control = pid, path, controlFor(agyterminal.Channel)
				}
			}
			live = append(live, o)
		} else if s.control && s.agyAllowed(o.Cwd) {
			o.Control = controlFor(agyChannel)
			stopped = append(stopped, o)
		} else {
			o.ResumeOriginal = s.agyWorkspaces != nil && s.agyWorkspaces(o.Cwd)
			stopped = append(stopped, o)
		}
		files[o.ID] = outsideFile{runtime: "agy", path: p, stopped: !active}
	}
	sort.Slice(stopped, func(i, j int) bool {
		if stopped[i].UpdatedAt.Equal(stopped[j].UpdatedAt) {
			return stopped[i].ID < stopped[j].ID
		}
		return stopped[i].UpdatedAt.After(stopped[j].UpdatedAt)
	})
	for _, o := range stopped[min(len(stopped), historyPerRuntime):] {
		delete(files, o.ID)
	}
	return live, stopped[:min(len(stopped), historyPerRuntime)]
}

// A resumed agy writes to the original conversation. Recheck the native
// workspace and presence immediately before starting, including queued turns.
// macOS reports /private/var for processes started under /var. Only
// accept aliases when both paths identify the very same directory.
func sameAgyWorkdir(recorded, dir string) bool {
	if recorded == "" || !filepath.IsAbs(dir) {
		return false
	}
	if recorded == filepath.Clean(dir) {
		return true
	}
	a, err := os.Stat(recorded)
	if err != nil || !a.IsDir() {
		return false
	}
	b, err := os.Stat(dir)
	return err == nil && os.SameFile(a, b)
}

func (s *outsideScanner) validateAgyResume(ctx context.Context, id, workdir string) error {
	if !agent.ValidAgyID(id) || !fileExists(filepath.Join(s.agyDir, "conversations", id+".db")) {
		return errors.New("找不到 agy 原会话")
	}
	m, ok := agyMetadata(ctx, s.agyDir)[id]
	if !ok || !sameAgyWorkdir(m.Cwd, workdir) {
		return errors.New("agy 原会话工作目录不匹配")
	}
	return s.checkAgyWriter(ctx, id, 0)
}

func (s *outsideScanner) agyTerminal(ctx context.Context, id string) (int, string) {
	dir := filepath.Join(s.agyDir, "life-agent")
	if fi, err := os.Lstat(dir); err != nil || !fi.IsDir() || fi.Mode().Perm()&0077 != 0 {
		return 0, ""
	}
	pid := agyterminal.Holder(ctx, s.agyDir, id)
	if pid > 0 {
		paths, _ := filepath.Glob(filepath.Join(dir, strconv.Itoa(pid)+"-*.sock"))
		if len(paths) == 1 && privateSocket(paths[0]) {
			return pid, paths[0]
		}
	}
	return 0, ""
}
