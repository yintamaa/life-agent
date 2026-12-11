package node

// Outside sessions: Claude Code and Codex sessions the user started on this
// machine themselves (a terminal, VS Code, the desktop app), not through a
// task. The node finds them from the CLIs' own files and reports a snapshot,
// so the UI lists them next to our agents; their transcript is read on demand.
// Read-only: nothing here types into, answers for or stops such a session.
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
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/yintamaa/life-agent/internal/agent"
)

// OutsideConfig: outside-session discovery (on unless disabled).
type OutsideConfig struct {
	Disabled bool `yaml:"disabled"`
	// Where the CLIs keep their files; default $CLAUDE_CONFIG_DIR or ~/.claude, $CODEX_HOME or ~/.codex.
	ClaudeDir string `yaml:"claude_dir"`
	CodexDir  string `yaml:"codex_dir"`
}

// Outside session states.
const (
	OutsideWorking = "working"
	OutsideNeeds   = "needs" // the CLI waits on a dialog of its own (permission, question)
	OutsideIdle    = "idle"
)

// OutsideSession is one live session the user runs themselves.
type OutsideSession struct {
	ID        string `json:"id"` // "claude:<session>" / "codex:<thread>"
	Runtime   string `json:"runtime"`
	SessionID string `json:"session_id"`
	PID       int    `json:"pid,omitempty"`
	Title     string `json:"title"`
	Cwd       string `json:"cwd"`
	Where     string `json:"where"` // 终端 / VS Code / 桌面 App / 后台
	State     string `json:"state"`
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

const (
	outsideEvery     = 5 * time.Second
	outsideHeartbeat = time.Minute
	// seqShift: Seq = line offset << seqShift | index of the event in the line.
	seqShift      = 4
	summaryTail   = 512 << 10 // bytes read from the end to sum a session up
	eventsTail    = 1 << 20   // first read of a transcript
	eventsChunk   = 4 << 20   // incremental read
	eventsMax     = 400
	outsideMaxRow = 50
)

// WatchOutside scans every few seconds and reports changes (and a heartbeat) until ctx ends.
func (n *Node) WatchOutside(ctx context.Context) {
	if n.cfg.Outside.Disabled {
		return
	}
	var last []byte
	var sent time.Time
	t := time.NewTicker(outsideEvery)
	defer t.Stop()
	for {
		list := n.outside.scan(ctx)
		b, _ := json.Marshal(list)
		if r, ok := n.hub.(outsideReporter); ok && (!bytes.Equal(b, last) || time.Since(sent) > outsideHeartbeat) {
			if err := r.OutsideSessions(ctx, n.cfg.Name, list); err != nil {
				slog.Debug("report outside sessions", "err", err)
			} else {
				last, sent = b, time.Now()
			}
		}
		select {
		case <-ctx.Done():
			return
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

// outsideScanner finds outside sessions; the zero value uses the default directories.
type outsideScanner struct {
	claudeDir, codexDir string
	// procs: pid → command name of the processes alive among pids.
	procs func(ctx context.Context, pids []int) map[int]string
	// held: base names of the files some process holds open.
	held func(ctx context.Context, files []string) map[string]bool

	mu    sync.Mutex
	files map[string]outsideFile // session id → its transcript (only these are ever read)
	sums  map[string]outsideSum  // transcript path → summary at a size
	paths map[string]string      // session id → transcript path (found once)
}

type outsideFile struct {
	path    string
	runtime string
}

type outsideSum struct {
	size, mod int64
	sum       transcriptSum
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
	s.files, s.sums, s.paths = map[string]outsideFile{}, map[string]outsideSum{}, map[string]string{}
}

func (s *outsideScanner) scan(ctx context.Context) []OutsideSession {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.init()
	files := map[string]outsideFile{}
	var out []OutsideSession
	out = append(out, s.scanClaude(ctx, files)...)
	out = append(out, s.scanCodex(ctx, files)...)
	s.files = files
	for p := range s.sums { // forget sessions that ended
		found := false
		for _, f := range files {
			if f.path == p {
				found = true
				break
			}
		}
		if !found {
			delete(s.sums, p)
		}
	}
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
	return out
}

var sessionIDRe = regexp.MustCompile(`^[0-9a-fA-F-]{8,64}$`)

type claudeEntry struct {
	PID             int    `json:"pid"`
	SessionID       string `json:"sessionId"`
	Cwd             string `json:"cwd"`
	StartedAt       int64  `json:"startedAt"`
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
		if json.Unmarshal(b, &e) != nil || e.PID <= 0 || !sessionIDRe.MatchString(e.SessionID) {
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
		comm, ok := alive[e.PID]
		if !ok || !looksLikeClaude(comm) || seen[e.SessionID] {
			continue // gone (a stale file), or the pid now belongs to something else
		}
		seen[e.SessionID] = true
		o := OutsideSession{
			ID: "claude:" + e.SessionID, Runtime: "claude-code", SessionID: e.SessionID, PID: e.PID,
			Title: e.Name, Cwd: e.Cwd, Where: claudeWhere(e), State: claudeState(e.Status),
			StartedAt: msTime(e.StartedAt), UpdatedAt: msTime(max(e.UpdatedAt, e.StatusUpdatedAt)),
		}
		if path := s.claudeTranscript(e.SessionID); path != "" {
			files[o.ID] = outsideFile{path: path, runtime: o.Runtime}
			s.apply(&o, path, agent.ParseClaudeTranscript)
		}
		if o.TurnAt.IsZero() && o.State != OutsideIdle {
			// The prompt is further back than the tail we read (a long turn):
			// the registry's last status change is the closest we have.
			o.TurnAt = msTime(e.StatusUpdatedAt)
		}
		out = append(out, o)
	}
	return out
}

func looksLikeClaude(comm string) bool {
	c := strings.ToLower(filepath.Base(comm))
	return strings.Contains(c, "claude") || c == "node" || c == "bun"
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
	ID         string    `json:"id"`
	Cwd        string    `json:"cwd"`
	Originator string    `json:"originator"`
	Source     string    `json:"source"`
	Timestamp  time.Time `json:"timestamp"`
}

func (s *outsideScanner) scanCodex(ctx context.Context, files map[string]outsideFile) []OutsideSession {
	locks, _ := filepath.Glob(filepath.Join(s.codexDir, "thread-writer-locks", "*.lock"))
	var cands []string
	for _, l := range locks {
		if id := strings.TrimSuffix(filepath.Base(l), ".lock"); sessionIDRe.MatchString(id) {
			cands = append(cands, l)
		}
	}
	if len(cands) == 0 {
		return nil
	}
	held := s.held(ctx, cands)
	var titles map[string]string
	var out []OutsideSession
	for _, l := range cands {
		if !held[filepath.Base(l)] {
			continue
		}
		id := strings.TrimSuffix(filepath.Base(l), ".lock")
		path := s.codexRollout(id)
		if path == "" {
			continue
		}
		meta, ok := readCodexMeta(path)
		if !ok || strings.Contains(meta.Originator, "exec") {
			continue // headless runs (codex exec, ours included) are someone else's to show
		}
		if titles == nil {
			titles = s.codexTitles()
		}
		o := OutsideSession{
			ID: "codex:" + id, Runtime: "codex", SessionID: id, Title: titles[id], Cwd: meta.Cwd,
			Where: codexWhere(meta), State: OutsideIdle, StartedAt: meta.Timestamp,
		}
		if fi, err := os.Stat(path); err == nil {
			o.UpdatedAt = fi.ModTime()
		}
		files[o.ID] = outsideFile{path: path, runtime: o.Runtime}
		s.apply(&o, path, agent.ParseCodexRollout)
		out = append(out, o)
	}
	return out
}

func codexWhere(m codexMeta) string {
	src, org := strings.ToLower(m.Source), strings.ToLower(m.Originator)
	switch {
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

func readCodexMeta(path string) (codexMeta, bool) {
	f, err := os.Open(path)
	if err != nil {
		return codexMeta{}, false
	}
	defer f.Close()
	r := bufio.NewReaderSize(f, 64<<10)
	line, err := r.ReadSlice('\n')
	if err != nil && !errors.Is(err, bufio.ErrBufferFull) && !errors.Is(err, io.EOF) {
		return codexMeta{}, false
	}
	// session_meta carries the base instructions and can be long: read just its fields.
	var v struct {
		Type    string    `json:"type"`
		Payload codexMeta `json:"payload"`
	}
	if errors.Is(err, bufio.ErrBufferFull) {
		rest, _ := io.ReadAll(io.LimitReader(r, 4<<20))
		line = append(append([]byte{}, line...), rest...)
		if i := bytes.IndexByte(line, '\n'); i >= 0 {
			line = line[:i]
		}
	}
	if json.Unmarshal(line, &v) != nil || v.Type != "session_meta" {
		return codexMeta{}, false
	}
	return v.Payload, true
}

// codexTitles reads thread names from session_index.jsonl (its tail; the latest name wins).
func (s *outsideScanner) codexTitles() map[string]string {
	out := map[string]string{}
	b, _, err := readTail(filepath.Join(s.codexDir, "session_index.jsonl"), summaryTail)
	if err != nil {
		return out
	}
	for _, line := range bytes.Split(b, []byte{'\n'}) {
		var v struct {
			ID   string `json:"id"`
			Name string `json:"thread_name"`
		}
		if json.Unmarshal(line, &v) == nil && v.ID != "" && v.Name != "" {
			out[v.ID] = v.Name
		}
	}
	return out
}

// transcriptSum is what the end of a transcript says about the session now.
type transcriptSum struct {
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
	fi, err := os.Stat(path)
	if err != nil {
		return
	}
	c, ok := s.sums[path]
	if !ok || c.size != fi.Size() || c.mod != fi.ModTime().UnixNano() {
		c = outsideSum{size: fi.Size(), mod: fi.ModTime().UnixNano(), sum: summarize(path, parse)}
		s.sums[path] = c
	}
	sum := c.sum
	if sum.title != "" && (sum.custom || o.Runtime == "claude-code" || o.Title == "") {
		o.Title = sum.title
	}
	o.LastText = sum.lastText
	o.TurnAt = sum.turnAt
	if sum.lastAt.After(o.UpdatedAt) {
		o.UpdatedAt = sum.lastAt
	}
	if o.Runtime == "codex" {
		switch {
		case sum.inTurn && sum.approval:
			o.State = OutsideNeeds
		case sum.inTurn:
			o.State = OutsideWorking
		}
	}
	if o.State != OutsideIdle && sum.tool.Tool != "" {
		o.Tool, o.ToolInput = sum.tool.Tool, sum.tool.Input
	}
	if o.Title == "" {
		o.Title = filepath.Base(o.Cwd)
	}
}

func summarize(path string, parse func([]byte) agent.TranscriptLine) transcriptSum {
	var sum transcriptSum
	b, _, err := readTail(path, summaryTail)
	if err != nil {
		return sum
	}
	for _, line := range bytes.Split(b, []byte{'\n'}) {
		if len(line) == 0 || line[0] != '{' {
			continue
		}
		l := parse(line)
		if l.Title != "" && (l.Custom || !sum.custom) {
			sum.title, sum.custom = l.Title, l.Custom || sum.custom
		}
		if l.TurnStart {
			sum.turnAt, sum.inTurn, sum.approval, sum.tool = l.At, true, false, agent.Event{}
		}
		if l.TurnEnd {
			sum.inTurn, sum.approval = false, false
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
	return sum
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

func (s *outsideScanner) events(id string, after int64) ([]OutsideEvent, error) {
	s.mu.Lock()
	f, ok := s.files[id]
	s.mu.Unlock()
	if !ok {
		return nil, errors.New("会话已结束或不在这台机器上")
	}
	parse := agent.ParseClaudeTranscript
	if f.runtime == "codex" {
		parse = agent.ParseCodexRollout
	}
	var b []byte
	var start int64
	var err error
	if after <= 0 {
		b, start, err = readTail(f.path, eventsTail)
	} else {
		b, start, err = readFrom(f.path, after>>seqShift, eventsChunk)
	}
	if err != nil {
		return nil, err
	}
	var out []OutsideEvent
	off := start
	for len(b) > 0 {
		i := bytes.IndexByte(b, '\n')
		if i < 0 {
			break // a line still being written: read it next time
		}
		line := b[:i]
		if len(line) > 0 && line[0] == '{' {
			for k, ev := range parse(line).Events {
				seq := off<<seqShift | int64(min(k, 1<<seqShift-1))
				if seq > after {
					out = append(out, OutsideEvent{Seq: seq, Event: ev})
				}
			}
		}
		off += int64(i) + 1
		b = b[i+1:]
	}
	if len(out) > eventsMax {
		out = out[len(out)-eventsMax:]
	}
	return out, nil
}

// readTail returns up to n bytes from the end of the file, starting on a line
// boundary, and the offset they start at.
func readTail(path string, n int64) ([]byte, int64, error) {
	f, err := os.Open(path)
	if err != nil {
		return nil, 0, err
	}
	defer f.Close()
	fi, err := f.Stat()
	if err != nil {
		return nil, 0, err
	}
	start := max(0, fi.Size()-n)
	b := make([]byte, fi.Size()-start)
	if _, err := f.ReadAt(b, start); err != nil && !errors.Is(err, io.EOF) {
		return nil, 0, err
	}
	if start > 0 { // drop the partial first line
		i := bytes.IndexByte(b, '\n')
		if i < 0 {
			return nil, fi.Size(), nil
		}
		b, start = b[i+1:], start+int64(i)+1
	}
	return b, start, nil
}

// readFrom returns up to n bytes starting at the line that begins at off.
func readFrom(path string, off, n int64) ([]byte, int64, error) {
	f, err := os.Open(path)
	if err != nil {
		return nil, 0, err
	}
	defer f.Close()
	fi, err := f.Stat()
	if err != nil {
		return nil, 0, err
	}
	if off >= fi.Size() {
		return nil, off, nil
	}
	b := make([]byte, min(n, fi.Size()-off))
	if _, err := f.ReadAt(b, off); err != nil && !errors.Is(err, io.EOF) {
		return nil, 0, err
	}
	return b, off, nil
}

// psAlive asks ps which of pids are running, with their command names.
func psAlive(ctx context.Context, pids []int) map[int]string {
	out := map[int]string{}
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
	b, _ := exec.CommandContext(ctx, "ps", "-o", "pid=,comm=", "-p", strings.Join(list, ",")).Output()
	for _, line := range strings.Split(string(b), "\n") {
		f := strings.Fields(line)
		if len(f) < 2 {
			continue
		}
		if pid, err := strconv.Atoi(f[0]); err == nil {
			out[pid] = strings.Join(f[1:], " ")
		}
	}
	return out
}

// lsofHeld asks lsof which of files some process has open, by base name (lsof
// may print a resolved path). It only reads; nothing is locked here.
func lsofHeld(ctx context.Context, files []string) map[string]bool {
	out := map[string]bool{}
	ctx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	b, _ := exec.CommandContext(ctx, "lsof", append([]string{"-F", "n", "--"}, files...)...).Output()
	for _, line := range strings.Split(string(b), "\n") {
		if strings.HasPrefix(line, "n") {
			out[filepath.Base(line[1:])] = true
		}
	}
	return out
}
