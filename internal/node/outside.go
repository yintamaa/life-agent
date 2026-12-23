package node

// Outside sessions: Claude Code and Codex sessions the user started on this
// machine themselves (a terminal, VS Code, the desktop app), not through a
// task. The node finds them from the CLIs' own files and reports a snapshot,
// so the UI lists them next to our agents; their transcript is read on demand.
// Discovery is read-only. Optional, explicit joins are handled in control.go.
//
//   - Claude Code keeps a registry, <config dir>/sessions/<pid>.json, with the
//     session id, cwd, status (busy / idle / shell / waiting) and name. Headless
//     runs (entrypoint sdk-…, our own `claude -p` too) are left out.
//   - Codex has none: a live thread holds a lock on
//     <codex home>/thread-writer-locks/<thread>.lock (held by its app-server,
//     seen through lsof); its rollout file says the cwd and turns.
//
// Both formats are the CLIs' internals and change between versions, so every
// read is lenient: a file that does not parse is skipped, never an error.

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"maps"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"slices"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/yintamaa/life-agent/pkg/agent"
)

// OutsideConfig: outside-session discovery (on unless disabled).
type OutsideConfig struct {
	Control   bool `yaml:"control"`
	Disabled  bool `yaml:"disabled"`
	LiveOnly  bool `yaml:"live_only"`
	LocalOnly bool `yaml:"local_only"` // Only the embedded node on its own Hub.
	// Where the CLIs keep their files; default $CLAUDE_CONFIG_DIR or ~/.claude, $CODEX_HOME or ~/.codex.
	ClaudeDir        string   `yaml:"claude_dir"`
	CodexDir         string   `yaml:"codex_dir"`
	AgyDir           string   `yaml:"agy_dir"`
	AgyACPWorkspaces []string `yaml:"agy_acp_workspaces"`
}

// Outside session states.
const (
	OutsideWorking = "working"
	OutsideNeeds   = "needs" // the CLI waits on a dialog of its own (permission, question)
	OutsideIdle    = "idle"
	OutsideStopped = "stopped"
)

// OutsideSession is one live or stopped session the user runs themselves.
type OutsideSession struct {
	Subagents      []OutsideChild `json:"subagents,omitempty"`
	ResumeOriginal bool           `json:"resume_original,omitempty"`
	ID             string         `json:"id"` // "claude:<session>" / "codex:<thread>"
	Runtime        string         `json:"runtime"`
	SessionID      string         `json:"session_id"`
	PID            int            `json:"pid,omitempty"`
	Title          string         `json:"title"`
	Cwd            string         `json:"cwd"`
	ProjectRoot    string         `json:"project_root,omitempty"` // display grouping only, never used to run commands
	Where          string         `json:"where"`                  // 终端 / VS Code / 桌面 App / 后台
	State          string         `json:"state"`
	Control        *Control       `json:"control,omitempty"`
	peer           string
	turnID         string
	writerPID      int
	// Tool / ToolInput: the latest step when nothing was said after it (the hub turns it into an activity line).
	Tool      string `json:"tool,omitempty"`
	ToolInput string `json:"tool_input,omitempty"`
	// LastText: the agent's latest words, for rows that are not working.
	LastText  string    `json:"last_text,omitempty"`
	StartedAt time.Time `json:"started_at"`
	TurnAt    time.Time `json:"turn_at,omitzero"`
	UpdatedAt time.Time `json:"updated_at"`
}

// OutsideEvent is one transcript event; Seq orders events and resumes reads.
type OutsideEvent struct {
	Seq int64 `json:"seq"`
	agent.Event
}

// OutsideEventsParams is the payload of the "outside_events" request.
type OutsideEventsParams struct {
	ID    string `json:"id"`
	After int64  `json:"after"`
}

// outsideReporter is implemented by hubs that list outside sessions.
type outsideReporter interface {
	OutsideSessions(ctx context.Context, node string, list []OutsideSession) error
}

// ValidOutsideID: what a session id may look like (UUIDs and Codex thread ids).
// The hub also checks reports from remote nodes against it.
var ValidOutsideID = regexp.MustCompile(`^[0-9a-fA-F-]{8,64}$`).MatchString

const (
	outsideEvery     = 5 * time.Second
	outsideHeartbeat = time.Minute
	// Seq = (line offset + 1) << seqShift | index of the event in the line:
	// never 0, and unique for up to 256 events in one line.
	seqShift = 8
	seqLine  = 1<<seqShift - 1
	// sumWindow: how much of a transcript's end is read the first time it is
	// seen; after that only what was appended. sumRestart: growth beyond this
	// since the last scan is read as a fresh window instead.
	sumWindow  = 4 << 20
	sumRestart = 32 << 20
	eventsTail = 1 << 20 // first read of a transcript in the panel
	eventsMax  = 400
	// maxLine: longer lines (inline images) are skipped, not parsed.
	maxLine       = 8 << 20
	outsideMaxRow = 50
)

// WatchOutside scans every few seconds and reports changes (and a heartbeat) until ctx ends.
func (n *Node) WatchOutside(ctx context.Context) {
	if n.cfg.Outside.Disabled {
		return
	}
	defer func() {
		n.outside.recoveryWG.Wait()
		n.outside.acting.Lock()
		defer n.outside.acting.Unlock()
		n.outside.decorate(nil, nil)
		n.outside.mu.Lock()
		n.outside.attached = nil
		n.outside.retries = nil
		n.outside.mu.Unlock()
	}()
	var last []byte
	var sent time.Time
	var list []OutsideSession
	attached := make(chan struct{}, 1)
	n.outside.mu.Lock()
	n.outside.attached = attached
	n.outside.mu.Unlock()
	updates := make(chan []OutsideSession)
	go n.discoverOutside(ctx, updates)
	for {
		select {
		case next, open := <-updates:
			if !open {
				return
			}
			list = next
			n.outside.rejoin(ctx, list)
		case <-attached:
			if list == nil {
				continue
			}
			list = slices.Clone(list)
		}
		n.outside.refreshAttachments(list)
		data, _ := json.Marshal(list)
		if reporter, ok := n.hub.(outsideReporter); ok && (!bytes.Equal(data, last) || time.Since(sent) > outsideHeartbeat) {
			if err := reporter.OutsideSessions(ctx, n.cfg.Name, list); err != nil {
				slog.Debug("report outside sessions", "err", err)
			} else {
				last, sent = data, time.Now()
			}
		}
	}
}

func (n *Node) discoverOutside(ctx context.Context, updates chan<- []OutsideSession) {
	defer close(updates)
	t := time.NewTicker(outsideEvery)
	defer t.Stop()
	for ctx.Err() == nil {
		list := n.outside.scan(ctx)
		setSessionProjects(list, n.workspaces()...)
		select {
		case <-ctx.Done():
			return
		case updates <- list:
		}
		select {
		case <-ctx.Done():
			return
		case <-n.outside.wake:
		case <-t.C:
		}
	}
}

// OutsideEvents reads a listed session's transcript after seq (0 = its latest part).
func (n *Node) OutsideEvents(id string, after int64) ([]OutsideEvent, error) {
	if n.cfg.Outside.Disabled {
		return nil, errors.New("这台机器没有开启外部会话发现")
	}
	return n.outside.events(id, after)
}

// procInfo is a running process as ps reports it.
type procInfo struct {
	comm  string
	start time.Time // zero when unknown
}

// outsideScanner finds outside sessions; the zero value uses the default directories.
type outsideScanner struct {
	startACP                    func(context.Context, OutsideSession) (*joinedSession, error)
	claudeDir, codexDir, agyDir string
	agyWorkspaces               func(string) bool
	agyACP                      map[string]string
	control                     bool
	wake                        chan struct{}
	attached                    chan struct{}
	acting                      sync.RWMutex
	inflight                    sync.Map
	pool                        codexPool
	retries                     map[string]*recovery
	rejoining                   int
	recoveryWG                  sync.WaitGroup
	joined                      map[string]*joinedSession
	// procs: the processes alive among pids.
	procs func(ctx context.Context, pids []int) map[int]procInfo
	// held: base names of the files some process holds open; an error means it could not tell.
	held func(ctx context.Context, files []string, pid int) (map[string]int, error)

	history      *outsideHistory
	liveChildren map[string]OutsideChild
	scanMu       sync.Mutex
	mu           sync.Mutex
	files        map[string]outsideFile // session id → its transcript (only these are ever read)
	sums         map[string]*outsideSum // transcript path → running summary
	paths        map[string]string      // session id → transcript path (found once)
	heldErr      bool                   // the last lock probe failed (logged once)
}

type outsideFile struct {
	cwd     string // reported location, never supplied by an image request
	stopped bool
	path    string // "" while the session has no transcript yet
	runtime string
	writer  *codexWriter
}

type codexWriter struct {
	lock string
	pid  int
	sum  outsideSum
}

func (s *outsideScanner) init() {
	if s.files != nil {
		return
	}
	home, _ := os.UserHomeDir()
	if s.claudeDir == "" {
		s.claudeDir = os.Getenv("CLAUDE_CONFIG_DIR")
		if s.claudeDir == "" {
			s.claudeDir = filepath.Join(home, ".claude")
		}
	}
	if s.codexDir == "" {
		s.codexDir = os.Getenv("CODEX_HOME")
		if s.codexDir == "" {
			s.codexDir = filepath.Join(home, ".codex")
		}
	}
	if s.procs == nil {
		s.procs = psAlive
	}
	if s.held == nil {
		s.held = lsofHeld
	}
	s.files, s.sums, s.paths = map[string]outsideFile{}, map[string]*outsideSum{}, map[string]string{}
}

func (s *outsideScanner) scan(ctx context.Context) []OutsideSession {
	s.scanMu.Lock()
	defer s.scanMu.Unlock()
	s.mu.Lock()
	s.init()
	observed := maps.Clone(s.joined)
	s.mu.Unlock()
	files := map[string]outsideFile{}
	out := []OutsideSession{}
	out = append(out, s.scanClaude(ctx, files)...)
	out = append(out, s.scanCodex(ctx, files)...)
	agy, stopped := s.scanAgy(ctx, files, observed)
	out = append(out, agy...)
	if ctx.Err() != nil {
		return nil
	}
	live := map[string]bool{}
	for _, f := range files {
		if !f.stopped {
			live[f.path] = true
		}
	}
	for p := range s.sums { // forget sessions that ended
		if !live[p] {
			delete(s.sums, p)
		}
	}
	s.decorate(out, observed)
	rank := map[string]int{OutsideNeeds: 0, OutsideWorking: 1, OutsideIdle: 2}
	sort.SliceStable(out, func(i, j int) bool {
		if rank[out[i].State] != rank[out[j].State] {
			return rank[out[i].State] < rank[out[j].State]
		}
		return out[i].UpdatedAt.After(out[j].UpdatedAt)
	})
	if len(out) > outsideMaxRow {
		out = out[:outsideMaxRow]
	}
	if s.history != nil {
		out = s.withHistory(ctx, out, files)
	}
	s.attachCodexChildren(out)
	if ctx.Err() != nil {
		return nil
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	for _, session := range out {
		if file, ok := files[session.ID]; ok {
			file.cwd = session.Cwd
			files[session.ID] = file
		}
	}
	s.files = files
	for _, o := range stopped {
		if r := s.retries[o.ID]; r != nil && r.matches(o) {
			o.Control.Reconnect = r.token
		}
	}
	return append(out, stopped...)
}

type claudeEntry struct {
	PeerProtocol    int    `json:"peerProtocol"`
	Peer            string `json:"messagingSocketPath"`
	PID             int    `json:"pid"`
	SessionID       string `json:"sessionId"`
	Cwd             string `json:"cwd"`
	StartedAt       int64  `json:"startedAt"`
	ProcStart       string `json:"procStart"`
	Kind            string `json:"kind"`
	Entrypoint      string `json:"entrypoint"`
	Status          string `json:"status"`
	Name            string `json:"name"`
	UpdatedAt       int64  `json:"updatedAt"`
	StatusUpdatedAt int64  `json:"statusUpdatedAt"`
	ParkedJobID     string `json:"parkedJobId"`
}

func (s *outsideScanner) scanClaude(ctx context.Context, files map[string]outsideFile) []OutsideSession {
	regs, _ := filepath.Glob(filepath.Join(s.claudeDir, "sessions", "*.json"))
	var entries []claudeEntry
	var pids []int
	for _, p := range regs {
		b, err := os.ReadFile(p)
		if err != nil {
			continue
		}
		var e claudeEntry
		if json.Unmarshal(b, &e) != nil || e.PID <= 0 || !ValidOutsideID(e.SessionID) {
			continue
		}
		if strconv.Itoa(e.PID)+".json" != filepath.Base(p) || e.ParkedJobID != "" ||
			strings.HasPrefix(e.Entrypoint, "sdk") || (e.Kind != "" && e.Kind != "interactive" && e.Kind != "bg") {
			continue
		}
		entries = append(entries, e)
		pids = append(pids, e.PID)
	}
	if len(entries) == 0 {
		return nil
	}
	alive := s.procs(ctx, pids)
	var out []OutsideSession
	seen := map[string]bool{}
	for _, e := range entries {
		p, ok := alive[e.PID]
		if !ok || !sameClaude(e, p) || seen[e.SessionID] {
			continue // gone (a stale file), or the pid now belongs to another process
		}
		seen[e.SessionID] = true
		o := OutsideSession{
			ID: "claude:" + e.SessionID, Runtime: "claude-code", SessionID: e.SessionID, PID: e.PID,
			Title: e.Name, Cwd: e.Cwd, Where: claudeWhere(e), State: claudeState(e.Status),
			StartedAt: msTime(e.StartedAt), UpdatedAt: msTime(max(e.UpdatedAt, e.StatusUpdatedAt)),
		}
		if e.PeerProtocol == 1 && filepath.Base(e.Peer) == strconv.Itoa(e.PID)+".sock" && filepath.IsAbs(e.Peer) {
			o.peer = e.Peer
		}
		path := s.claudeTranscript(e.SessionID)
		files[o.ID] = outsideFile{path: path, runtime: o.Runtime} // listed even before its first prompt
		if path != "" {
			s.apply(&o, path, agent.ParseClaudeTranscript)
		}
		if o.TurnAt.IsZero() && o.State != OutsideIdle {
			// The prompt is further back than what was read (a long turn):
			// the registry's last status change is the closest we have.
			o.TurnAt = msTime(e.StatusUpdatedAt)
		}
		out = append(out, o)
	}
	return out
}

// sameClaude: the live process is the one that wrote the registry entry, not
// an unrelated one that got its pid after a crash left the file behind.
func sameClaude(e claudeEntry, p procInfo) bool {
	c := strings.ToLower(filepath.Base(p.comm))
	if !strings.Contains(c, "claude") && c != "node" && c != "bun" {
		return false
	}
	if p.start.IsZero() {
		return true // ps could not say; the name has to do
	}
	// procStart is the process start Claude Code recorded (UTC, ps lstart format).
	if t, err := time.ParseInLocation(lstartLayout, strings.Join(strings.Fields(e.ProcStart), " "), time.UTC); err == nil {
		d := p.start.Sub(t)
		return d > -2*time.Second && d < 2*time.Second
	}
	// Otherwise: a session starts after its process; a process that started
	// later than the session cannot be the one that wrote it.
	return e.StartedAt <= 0 || !p.start.After(msTime(e.StartedAt).Add(2*time.Second))
}

func claudeState(status string) string {
	switch status {
	case "busy":
		return OutsideWorking
	case "waiting":
		return OutsideNeeds
	}
	return OutsideIdle // idle; shell = idle with a background command running
}

func claudeWhere(e claudeEntry) string {
	ep := strings.ToLower(e.Entrypoint)
	switch {
	case e.Kind == "bg":
		return "后台"
	case strings.Contains(ep, "vscode"):
		return "VS Code"
	case strings.Contains(ep, "jetbrains"):
		return "JetBrains"
	case strings.Contains(ep, "desktop"):
		return "桌面 App"
	}
	return "终端"
}

func msTime(ms int64) time.Time {
	if ms <= 0 {
		return time.Time{}
	}
	return time.UnixMilli(ms)
}

func (s *outsideScanner) claudeTranscript(id string) string {
	if p, ok := s.paths[id]; ok {
		if _, err := os.Stat(p); err == nil {
			return p
		}
	}
	m, _ := filepath.Glob(filepath.Join(s.claudeDir, "projects", "*", id+".jsonl"))
	if len(m) == 0 {
		return "" // a new session writes its transcript with the first prompt
	}
	s.paths[id] = m[0]
	return m[0]
}

type codexMeta struct {
	ID           string    `json:"id"`
	Cwd          string    `json:"cwd"`
	Originator   string    `json:"originator"`
	Source       string    `json:"source"`
	ThreadSource string    `json:"thread_source"`
	ThreadOrigin string    `json:"threadSource"`
	Timestamp    time.Time `json:"timestamp"`
}

func (s *outsideScanner) scanCodex(ctx context.Context, files map[string]outsideFile) []OutsideSession {
	s.liveChildren = make(map[string]OutsideChild)
	locks, _ := filepath.Glob(filepath.Join(s.codexDir, "thread-writer-locks", "*.lock"))
	var cands []string
	for _, l := range locks {
		if id := strings.TrimSuffix(filepath.Base(l), ".lock"); ValidOutsideID(id) {
			cands = append(cands, l)
		}
	}
	if len(cands) == 0 {
		s.heldErr = false
		return nil
	}
	held, err := s.held(ctx, cands, 0)
	if err != nil {
		if !s.heldErr {
			slog.Warn("outside sessions: can't tell which Codex threads are live; Codex sessions are not listed", "err", err)
		}
		s.heldErr = true
		return nil
	}
	s.heldErr = false
	var titles map[string]string
	var out []OutsideSession
	for _, l := range cands {
		pid := held[filepath.Base(l)]
		if pid <= 0 {
			continue
		}
		id := strings.TrimSuffix(filepath.Base(l), ".lock")
		path := s.codexRollout(id)
		if path == "" {
			continue
		}
		session, ok := liveCodexSession(id, path, pid)
		if !ok {
			if child, found := readCodexChild(path, true); found && child.ID == id {
				s.liveChildren[id] = child
			}
			continue // headless runs (codex exec, ours included) are someone else's to show
		}
		if titles == nil {
			titles = s.codexTitles()
		}
		session.Title = titles[id]
		s.apply(&session, path, agent.ParseCodexRollout)
		sum := s.sums[path]
		if sum == nil {
			continue
		}
		writer := &codexWriter{lock: l, pid: pid, sum: *sum}
		files[session.ID] = outsideFile{path: path, runtime: session.Runtime, writer: writer}
		out = append(out, session)
	}
	return out
}

func liveCodexSession(id, path string, pid int) (OutsideSession, bool) {
	meta, ok := readCodexMeta(path)
	if !ok || meta.ID != id {
		return OutsideSession{}, false
	}
	return OutsideSession{
		ID: "codex:" + id, Runtime: "codex", SessionID: id, Cwd: meta.Cwd,
		Where: codexWhere(meta), State: OutsideIdle, StartedAt: meta.Timestamp, writerPID: pid,
	}, true
}

func codexWhere(m codexMeta) string {
	src, org := strings.ToLower(m.Source), strings.ToLower(m.Originator)
	switch {
	case strings.Contains(src, "vscode") && strings.Contains(org, "tui"):
		return "Codex"
	case strings.Contains(src, "vscode"):
		return "VS Code"
	case strings.Contains(org, "desktop") || strings.Contains(org, "app"):
		return "桌面 App"
	}
	return "终端"
}

func (s *outsideScanner) codexRollout(id string) string {
	if p, ok := s.paths[id]; ok {
		if _, err := os.Stat(p); err == nil {
			return p
		}
	}
	m, _ := filepath.Glob(filepath.Join(s.codexDir, "sessions", "*", "*", "*", "rollout-*"+id+".jsonl"))
	if len(m) == 0 {
		return ""
	}
	s.paths[id] = m[len(m)-1]
	return m[len(m)-1]
}

// readCodexMeta reads the first line (session_meta; it carries the base
// instructions and can be long).
func readCodexMeta(path string) (codexMeta, bool) {
	f, err := os.Open(path)
	if err != nil {
		return codexMeta{}, false
	}
	defer f.Close()
	line, err := bufio.NewReader(io.LimitReader(f, maxLine)).ReadBytes('\n')
	if err != nil && !errors.Is(err, io.EOF) {
		return codexMeta{}, false
	}
	var v struct {
		Type    string    `json:"type"`
		Payload codexMeta `json:"payload"`
	}
	if json.Unmarshal(line, &v) != nil || v.Type != "session_meta" {
		return codexMeta{}, false
	}
	meta := v.Payload
	if strings.Contains(meta.Originator, "exec") || meta.Source == "exec" ||
		strings.EqualFold(meta.ThreadSource, "subagent") || strings.EqualFold(meta.ThreadOrigin, "subagent") ||
		strings.EqualFold(meta.Source, "subagent") {
		return codexMeta{}, false
	}
	return meta, true
}

// codexTitles reads thread names from session_index.jsonl (its tail; the latest name wins).
func (s *outsideScanner) codexTitles() map[string]string {
	out := map[string]string{}
	f, err := os.Open(filepath.Join(s.codexDir, "session_index.jsonl"))
	if err != nil {
		return out
	}
	defer f.Close()
	if fi, err := f.Stat(); err == nil && fi.Size() > sumWindow {
		_, _ = f.Seek(fi.Size()-sumWindow, io.SeekStart)
	}
	_ = eachLine(f, func(_ int64, line []byte) bool {
		var v struct {
			ID   string `json:"id"`
			Name string `json:"thread_name"`
		}
		if json.Unmarshal(line, &v) == nil && v.ID != "" && v.Name != "" {
			out[v.ID] = v.Name
		}
		return true
	})
	return out
}

// outsideSum is a running summary of one transcript: what the lines read so
// far (up to off) say about the session now. Each scan reads only what was
// appended, so a long turn's start is never lost behind a fixed window.
type outsideSum struct {
	turnID   string
	off      int64 // where to read next (end of the last complete line, once aligned)
	aligned  bool  // off is at a line start
	partial  bool  // reading started mid-file: turn boundaries before it are unknown
	boundary bool  // a turn start or end was seen
	title    string
	custom   bool
	lastText string
	tool     agent.Event // latest step with nothing said after it
	turnAt   time.Time
	inTurn   bool // Codex: a turn started and has not ended
	approval bool // Codex: asked for permission after the latest step
	lastAt   time.Time
}

func (s *outsideScanner) apply(o *OutsideSession, path string, parse func([]byte) agent.TranscriptLine) {
	s.sums[path] = applyTranscript(o, path, parse, s.sums[path])
}

func applyTranscript(o *OutsideSession, path string, parse func([]byte) agent.TranscriptLine, sum *outsideSum) *outsideSum {
	fi, err := os.Stat(path)
	if err != nil {
		return nil
	}
	if sum == nil || fi.Size() < sum.off || fi.Size()-sum.off > sumRestart {
		sum = &outsideSum{off: max(0, fi.Size()-sumWindow)}
		sum.partial, sum.aligned = sum.off > 0, sum.off == 0
	}
	if fi.Size() > sum.off && sum.read(path, parse) != nil {
		return nil
	}
	if sum.title != "" && (sum.custom || o.Runtime == "claude-code" || o.Title == "") {
		o.Title = sum.title
	}
	o.LastText = sum.lastText
	o.TurnAt = sum.turnAt
	o.turnID = sum.turnID
	if sum.lastAt.After(o.UpdatedAt) {
		o.UpdatedAt = sum.lastAt
	}
	if fi.ModTime().After(o.UpdatedAt) && o.Runtime == "codex" {
		o.UpdatedAt = fi.ModTime()
	}
	if o.Runtime == "codex" || o.Runtime == "agy" {
		inTurn := sum.inTurn
		if !sum.boundary && sum.partial {
			// Nothing in the window says whether a turn is open (one very long
			// turn): a file still being written means it is.
			inTurn = time.Since(fi.ModTime()) < 90*time.Second
		}
		switch {
		case inTurn && sum.approval:
			o.State = OutsideNeeds
		case inTurn:
			o.State = OutsideWorking
		}
	}
	if o.State != OutsideIdle && sum.tool.Tool != "" {
		o.Tool, o.ToolInput = sum.tool.Tool, sum.tool.Input
	}
	if o.Title == "" {
		o.Title = filepath.Base(o.Cwd)
	}
	return sum
}

// read folds the lines appended since off into the summary.
func (sum *outsideSum) read(path string, parse func([]byte) agent.TranscriptLine) error {
	f, err := os.Open(path)
	if err != nil {
		return err
	}
	defer f.Close()
	start := sum.off
	if _, err := f.Seek(start, io.SeekStart); err != nil {
		return err
	}
	end, err := eachLineFrom(f, start, !sum.aligned, func(_ int64, line []byte) bool {
		sum.fold(parse(line))
		return true
	})
	if end > start {
		sum.off, sum.aligned = end, true
	}
	return err
}

func (sum *outsideSum) fold(l agent.TranscriptLine) {
	if l.Title != "" && (l.Custom || !sum.custom) {
		sum.title, sum.custom = l.Title, l.Custom || sum.custom
	}
	if l.TurnStart {
		sum.turnID = l.TurnID
		sum.turnAt, sum.inTurn, sum.approval, sum.tool, sum.boundary = l.At, true, false, agent.Event{}, true
	}
	if l.TurnEnd {
		sum.inTurn, sum.approval, sum.boundary = false, false, true
	}
	if l.Approval {
		sum.approval = true
	}
	for _, ev := range l.Events {
		switch ev.Type {
		case agent.EvTool:
			sum.tool, sum.approval = ev, false
		case agent.EvToolResult:
			sum.approval = false
		case agent.EvText:
			sum.lastText, sum.tool = clipText(ev.Text, 200), agent.Event{}
		case agent.EvUser:
			if !l.TurnStart { // Codex: the prompt's own line; the turn started on task_started
				sum.lastText = ""
			}
		}
		if !ev.At.IsZero() {
			sum.lastAt = ev.At
		}
	}
}

var (
	mdLink  = regexp.MustCompile(`\[([^\]]*)\]\([^)]*\)`)
	mdMarks = strings.NewReplacer("**", "", "__", "", "`", "", "# ", "")
)

// clipText makes a one-line preview: Markdown links become their text, emphasis and code marks go.
func clipText(s string, n int) string {
	s = mdMarks.Replace(mdLink.ReplaceAllString(s, "$1"))
	s = strings.Join(strings.Fields(s), " ")
	if r := []rune(s); len(r) > n {
		return string(r[:n]) + "…"
	}
	return s
}

// events reads a listed session's transcript. after = 0: the latest events
// (up to eventsMax from the last eventsTail bytes). Otherwise the first
// eventsMax events after that seq, scanning past any stretch of lines with
// nothing to show.
func (s *outsideScanner) events(id string, after int64) ([]OutsideEvent, error) {
	s.mu.Lock()
	f, ok := s.files[id]
	s.mu.Unlock()
	if !ok {
		return nil, errors.New("会话已结束或不在这台机器上")
	}
	if f.path == "" {
		return []OutsideEvent{}, nil // listed, but nothing said yet
	}
	parse := transcriptReader(f.runtime)
	file, err := os.Open(f.path)
	if err != nil {
		return nil, err
	}
	defer file.Close()
	fi, err := file.Stat()
	if err != nil {
		return nil, err
	}
	start, skipFirst := int64(0), false
	if after <= 0 {
		start = max(0, fi.Size()-eventsTail)
		skipFirst = start > 0
	} else {
		start = after>>seqShift - 1 // the line the cursor event is in
		if after == seqLine {
			start = 0
		}
		if start < 0 || start > fi.Size() {
			return nil, errors.New("读取位置无效")
		}
	}
	if _, err := file.Seek(start, io.SeekStart); err != nil {
		return nil, err
	}
	out := []OutsideEvent{}
	_, err = eachLineFrom(file, start, skipFirst, func(off int64, line []byte) bool {
		for k, ev := range parse(line).Events {
			seq := (off+1)<<seqShift | int64(min(k, seqLine))
			if seq > after {
				out = append(out, OutsideEvent{Seq: seq, Event: ev})
			}
		}
		return after <= 0 || len(out) < eventsMax // an incremental read returns its first page
	})
	if err != nil {
		return nil, err
	}
	if len(out) > eventsMax {
		out = out[len(out)-eventsMax:]
	}
	return out, nil
}

func eachLine(r io.Reader, fn func(off int64, line []byte) bool) error {
	_, err := eachLineFrom(r, 0, false, fn)
	return err
}

// eachLineFrom calls fn with each complete JSON line of r (which starts at
// file offset base) and the line's offset, until fn returns false. skipFirst
// drops the first line (a partial one, when reading starts mid-file). Lines
// over maxLine are skipped; an unfinished last line is left for later. It
// returns the offset just past the last line consumed.
func eachLineFrom(r io.Reader, base int64, skipFirst bool, fn func(off int64, line []byte) bool) (int64, error) {
	br := bufio.NewReaderSize(r, 64<<10)
	off := base // start of the current line
	var buf []byte
	var n int64 // bytes of the current line so far
	long := false
	for {
		chunk, err := br.ReadSlice('\n')
		n += int64(len(chunk))
		if !long {
			if len(buf)+len(chunk) > maxLine {
				long, buf = true, nil
			} else {
				buf = append(buf, chunk...)
			}
		}
		if errors.Is(err, bufio.ErrBufferFull) {
			continue
		}
		if err != nil {
			if errors.Is(err, io.EOF) {
				return off, nil // an unfinished line (or none) is not consumed
			}
			return off, err
		}
		lineOff := off
		off += n
		line := bytes.TrimRight(buf, "\r\n")
		skip := long || skipFirst
		buf, n, long, skipFirst = buf[:0], 0, false, false
		if !skip && len(line) > 0 && line[0] == '{' && !fn(lineOff, line) {
			return off, nil
		}
	}
}

// lstartLayout is ps's lstart format (also Claude Code's procStart).
const lstartLayout = "Mon Jan 2 15:04:05 2006"

// psAlive asks ps which of pids are running, with their names and start times.
func psAlive(ctx context.Context, pids []int) map[int]procInfo {
	out := map[int]procInfo{}
	if len(pids) == 0 {
		return out
	}
	list := make([]string, len(pids))
	for i, p := range pids {
		list[i] = strconv.Itoa(p)
	}
	ctx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	// ps exits 1 when some pids are gone; the rows it printed still count.
	cmd := exec.CommandContext(ctx, systemTool("ps"), "-o", "pid=,lstart=,comm=", "-p", strings.Join(list, ","))
	cmd.Env = append(os.Environ(), "LC_ALL=C") // English month and day names
	b, _ := cmd.Output()
	for _, line := range strings.Split(string(b), "\n") {
		f := strings.Fields(line)
		if len(f) < 7 { // pid, 5 lstart fields, comm
			continue
		}
		pid, err := strconv.Atoi(f[0])
		if err != nil {
			continue
		}
		p := procInfo{comm: strings.Join(f[6:], " ")}
		if t, err := time.ParseInLocation(lstartLayout, strings.Join(f[1:6], " "), time.Local); err == nil {
			p.start = t
		}
		out[pid] = p
	}
	return out
}

// systemTool finds ps / lsof even when PATH lacks the system directories
// (a LaunchAgent's PATH often does: lsof is in /usr/sbin on macOS).
func systemTool(name string) string {
	if p, err := exec.LookPath(name); err == nil {
		return p
	}
	for _, dir := range []string{"/usr/sbin", "/usr/bin", "/bin", "/sbin"} {
		if p := filepath.Join(dir, name); fileExists(p) {
			return p
		}
	}
	return name
}

func fileExists(p string) bool {
	fi, err := os.Stat(p)
	return err == nil && !fi.IsDir()
}

// lsofHeld asks lsof which of files some process has open, by base name (lsof
// may print a resolved path). It only reads; nothing is locked here. lsof
// exits 1 when some of the files are not open: that is an answer, not a
// failure; not being able to run it is.
func lsofHeld(ctx context.Context, files []string, pid int) (map[string]int, error) {
	out := map[string]int{}
	if len(files) == 0 {
		return out, nil
	}
	ctx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	args := []string{"-nP", "-F", "pn"}
	if pid > 0 {
		args = append(args, "-a", "-p", strconv.Itoa(pid))
	}
	args = append(args, "--")
	b, err := exec.CommandContext(ctx, systemTool("lsof"), append(args, files...)...).Output()
	var exit *exec.ExitError
	if err != nil && (!errors.As(err, &exit) || exit.ExitCode() != 1 || ctx.Err() != nil || pid > 0) {
		return nil, err
	}
	var holder int
	for _, line := range strings.Split(string(b), "\n") {
		if raw, ok := strings.CutPrefix(line, "p"); ok {
			holder, _ = strconv.Atoi(raw)
		} else if strings.HasPrefix(line, "n") && holder > 0 && (pid == 0 || pid == holder) {
			out[filepath.Base(line[1:])] = holder
		}
	}
	return out, nil
}
