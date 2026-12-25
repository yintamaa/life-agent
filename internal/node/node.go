// Package node is the per-machine executor. Each machine that should run
// agents (and, later, host connectors) runs one node; the hub decides what
// to run, the node runs it where the code and credentials live.
//
// The node is deliberately stateless about tasks: every turn request carries
// runtime, workspace and native session id, and the work directory is
// derived from the task id. A node restart loses only in-flight turns.
package node

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"runtime"
	"slices"
	"sort"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/yintamaa/life-agent/pkg/agent"
	"github.com/yintamaa/life-agent/pkg/approval"
	"github.com/yintamaa/life-agent/pkg/localproc"
	"github.com/yintamaa/life-agent/pkg/scheduler"
	"github.com/yintamaa/life-agent/pkg/sessionproject"
	"github.com/yintamaa/life-agent/pkg/workspace"
)

// EvState is a node-level event carrying the session state in Text.
const EvState = "state"

// Session states.
const (
	StateRunning   = "running"
	StateIdle      = "idle" // turn finished, can take follow-up input
	StateFailed    = "failed"
	StateCancelled = "cancelled"
)

// Config for one node.
type Config struct {
	Name           string         `yaml:"name"`
	DataDir        string         `yaml:"data_dir"`
	Claude         RuntimeConfig  `yaml:"claude_code"`
	Codex          RuntimeConfig  `yaml:"codex"`
	T3             RuntimeConfig  `yaml:"t3"`
	Trae           RuntimeConfig  `yaml:"traecli"`
	Agy            RuntimeConfig  `yaml:"agy"`
	Workspaces     []Workspace    `yaml:"workspaces"`
	ProjectFolders ProjectFolders `yaml:"project_folders,omitempty"`
	// Set only by the trusted pairing host, never from a Hub frame.
	pairBase string
	Approval Policy `yaml:"approval"`
	// MaxConcurrent caps how many background turns run at once on this machine; the
	// rest wait here in order (the hub shows them as queued). 0 = no limit.
	MaxConcurrent int `yaml:"max_concurrent"`
	// Outside: list the Claude Code / Codex / agy sessions the user started here
	// themselves (see outside.go).
	Outside OutsideConfig `yaml:"outside"`
}

// RuntimeConfig enables one agent CLI.
type RuntimeConfig struct {
	Enabled  bool   `yaml:"enabled"`
	Path     string `yaml:"path"`
	Model    string `yaml:"model"`
	Provider string `yaml:"provider"`
	disabled bool
}

func (cfg *RuntimeConfig) UnmarshalYAML(unmarshal func(any) error) error {
	var fields struct {
		Enabled  *bool `yaml:"enabled"`
		Path     string
		Model    string
		Provider string
	}
	if err := unmarshal(&fields); err != nil {
		return err
	}
	*cfg = RuntimeConfig{Path: fields.Path, Model: fields.Model, Provider: fields.Provider}
	if fields.Enabled != nil {
		cfg.Enabled, cfg.disabled = *fields.Enabled, !*fields.Enabled
	}
	return nil
}

// Workspace is a directory agents may work in.
type Workspace struct {
	scope *workspace.Folders
	added bool // confirmed in this Hub, not configured for other Hubs
	// LocalTools pins CLI identities for this checkout on its own hub only.
	LocalTools map[string]string `yaml:"local_tools,omitempty" json:"-"`
	Name       string            `yaml:"name"`
	Path       string            `yaml:"path"`
	Worktree   bool              `yaml:"worktree"` // each task gets its own git worktree + branch
}

// Info is what the node advertises to the hub.
type Info struct {
	LocalWorkspaces bool `json:"local_workspaces,omitempty"`
	ProjectFolders  bool `json:"project_folders,omitempty"`
	ProjectDisabled bool `json:"project_disabled,omitempty"`

	Name          string          `json:"name"`
	Runtimes      []RuntimeInfo   `json:"runtimes"`
	Tools         []ToolInfo      `json:"tools,omitempty"`
	Workspaces    []WorkspaceInfo `json:"workspaces"`
	MaxConcurrent int             `json:"max_concurrent,omitempty"`
	// ForkTurns ensures an older node never silently starts an empty session.
	ForkTurns    bool `json:"fork_turns,omitempty"`
	Effort       bool `json:"effort,omitempty"`
	ModelCatalog bool `json:"model_catalog,omitempty"`
	// ReadOnlyTurns: this node enforces TurnReq.ReadOnly. Older nodes ignore
	// the field, so the hub must not run a read-only agent (小刺) on them.
	ReadOnlyTurns bool `json:"read_only_turns,omitempty"`
}

// RuntimeInfo describes one detected CLI.
type RuntimeInfo struct {
	Quota string `json:"quota,omitempty"` // ready, unsupported, or absent on old nodes
	// Older T3/TRAE adapters accepted ordinary tasks but rejected Main.
	MainTurns  bool     `json:"main_turns,omitempty"`
	Name       string   `json:"name"`
	Version    string   `json:"version"`
	Error      string   `json:"error,omitempty"`
	Workspaces []string `json:"workspaces,omitempty"`
}

func (runtime RuntimeInfo) Available(workspace string) bool {
	return runtime.Error == "" && (len(runtime.Workspaces) == 0 || slices.Contains(runtime.Workspaces, workspace))
}

// WorkspaceInfo describes one workspace.
type WorkspaceInfo struct {
	Name        string `json:"name"`
	Path        string `json:"path"`
	Worktree    bool   `json:"worktree"`
	ProjectRoot string `json:"project_root,omitempty"` // display grouping only, not the configured path
}

// TurnReq asks the node to run one turn of a task.
type TurnReq struct {
	WorkspaceTarget *workspace.Location `json:"workspace_target,omitempty"`

	Interactive bool         `json:"-"`
	Chat        *agent.Chat  `json:"chat,omitempty"`
	Preview     func(string) `json:"-"`
	// Only supplied by the local Hub for a server-generated delivery checkout.
	DeliveryDir string `json:"-"`
	ForkFrom    string `json:"fork_from,omitempty"`
	TaskID      string `json:"task_id"`
	Runtime     string `json:"runtime"`
	Workspace   string `json:"workspace"`
	Prompt      string `json:"prompt"`
	Model       string `json:"model,omitempty"`
	Effort      string `json:"effort,omitempty"`
	SessionID   string `json:"session_id,omitempty"` // resume this native session
	Main        bool   `json:"main,omitempty"`       // set by the hub only for the foreground assistant
	// ReadOnly: the agent may only read. Anything
	// else is refused on the spot instead of asking the user.
	ReadOnly bool `json:"read_only,omitempty"`
}

// ApprovalReq is sent to the hub when a tool call needs a human.
type ApprovalReq struct {
	ID        string    `json:"id"`
	TaskID    string    `json:"task_id"`
	Tool      string    `json:"tool"`
	Input     string    `json:"input"`
	Reason    string    `json:"reason"`
	ExpiresAt time.Time `json:"expires_at"`
}

// Hub is how a node reports back (in-process or over the node link).
type Hub interface {
	SessionEvent(ctx context.Context, taskID string, ev agent.Event) error
	ApprovalRequest(ctx context.Context, req ApprovalReq) error
}

// ErrUnknownApproval: the approval already timed out or was decided.
var ErrUnknownApproval = errors.New("审批已过期或已处理")

// Node runs agent turns on this machine.
type Node struct {
	cfg      Config
	hub      Hub
	runtimes map[string]agent.Runtime
	hookExe  string

	mu           sync.Mutex
	sock         string // published only while the private hook listener is active
	paused       bool
	sessions     map[string]*session
	agyConnected map[string]bool
	pending      map[string]chan hookResponse

	foreground *scheduler.Pool
	workers    *scheduler.Pool

	outside outsideScanner

	quotaReads sync.Map // deduplicate simultaneous requests for the same adapter
	models     modelCache
	agyModels  modelCache
	infoMu     sync.Mutex
	info       *Info
	toolMu     sync.Mutex
	scoped     map[string]scopedRuntime

	localWorkspaces atomic.Pointer[[]Workspace]
}

type session struct {
	interrupt context.CancelCauseFunc
	finished  chan struct{}
	input     agent.LiveInput
	token     string
	agyID     string
	workdir   string
	cancel    context.CancelFunc
	readOnly  bool
}

// New creates a node. selfExe is this binary (used as the hook command).
func New(cfg Config, hub Hub, selfExe string) (*Node, error) {
	if cfg.Name == "" {
		h, _ := os.Hostname()
		cfg.Name = strings.Split(h, ".")[0]
	}
	if cfg.DataDir == "" {
		cfg.DataDir = "data"
	}
	cfg.Workspaces = slices.Clone(cfg.Workspaces)
	cfg.DataDir = expandHome(cfg.DataDir)
	cfg.Approval.Timeout = cfg.Approval.WithDefaults().Timeout
	cfg.Claude.Path, cfg.Codex.Path = expandHome(cfg.Claude.Path), expandHome(cfg.Codex.Path)
	if cfg.MaxConcurrent < 0 {
		return nil, fmt.Errorf("max_concurrent must be >= 0, got %d", cfg.MaxConcurrent)
	}
	n := &Node{foreground: scheduler.NewPool(1), workers: scheduler.NewPool(cfg.MaxConcurrent), cfg: cfg, hub: hub, runtimes: map[string]agent.Runtime{},
		sessions: map[string]*session{}, pending: map[string]chan hookResponse{}}
	if cfg.Claude.Enabled {
		n.runtimes["claude-code"] = n.adapter("claude-code", cfg.Claude.Path)
	}
	if cfg.Codex.Enabled {
		n.runtimes["codex"] = n.adapter("codex", cfg.Codex.Path)
	}
	if cfg.T3.Enabled {
		n.runtimes["t3"] = n.adapter("t3", expandHome(cfg.T3.Path))
	}
	if cfg.Trae.Enabled {
		n.runtimes["traecli"] = n.adapter("traecli", expandHome(cfg.Trae.Path))
	}
	agyDir := expandHome(cfg.Outside.AgyDir)
	if agyDir == "" {
		agyDir = os.Getenv("ANTIGRAVITY_CLI_CONFIG_DIR")
	}
	if agyDir == "" {
		agyDir = expandHome("~/.gemini/antigravity-cli")
	}
	n.outside.agyDir = agyDir
	n.outside.startACP = n.connectAgy
	n.outside.agyACP = map[string]string{}
	for _, path := range cfg.Outside.AgyACPWorkspaces {
		cwd := filepath.Clean(expandHome(path))
		if !filepath.IsAbs(cwd) || filepath.Dir(cwd) == cwd {
			return nil, errors.New("agy_acp_workspaces 需要具体的绝对目录")
		}
		if real, err := filepath.EvalSymlinks(cwd); err == nil && filepath.Dir(real) != real {
			n.outside.agyACP[cwd] = real
		}
	}
	if cfg.Agy.Enabled {
		n.outside.agyWorkspaces = func(path string) bool {
			return slices.ContainsFunc(n.workspaces(), func(w Workspace) bool { return !w.Worktree && w.Path == path })
		}
		n.runtimes["agy"] = n.adapter("agy", expandHome(cfg.Agy.Path))
	}
	n.outside.control = cfg.Outside.Control
	n.outside.wake = make(chan struct{}, 1)
	n.outside.claudeDir, n.outside.codexDir = expandHome(cfg.Outside.ClaudeDir), expandHome(cfg.Outside.CodexDir)
	if !cfg.Outside.Disabled && !cfg.Outside.LiveOnly {
		n.outside.history = &outsideHistory{path: filepath.Join(cfg.DataDir, "outside-index.json")}
	}
	for i, ws := range cfg.Workspaces {
		if ws.Name == "" || ws.Path == "" {
			return nil, fmt.Errorf("workspace #%d needs name and path", i+1)
		}
		cfg.Workspaces[i].Path = expandHome(ws.Path)
	}
	if client, ok := hub.(*Client); ok && (client.local || n.pairedProjects()) {
		if err := n.loadWorkspaces(); err != nil {
			return nil, err
		}
	}
	n.hookExe = selfExe
	return n, nil
}

// RegisterRuntime adds or replaces a runtime (tests, custom CLIs).
func (n *Node) RegisterRuntime(rt agent.Runtime) {
	n.infoMu.Lock()
	n.runtimes[rt.Name()] = rt
	n.info = nil
	n.infoMu.Unlock()
}

// Name returns the node name.
func (n *Node) Name() string { return n.cfg.Name }

// SetHub sets the hub link (used by the remote client, which is created after the node).
func (n *Node) SetHub(h Hub) {
	n.toolMu.Lock()
	defer n.toolMu.Unlock()
	n.infoMu.Lock()
	defer n.infoMu.Unlock()
	n.localWorkspaces.Store(nil)
	n.hub, n.info, n.scoped = h, nil, nil
}

// ExpandHome expands a leading ~/ to the user's home directory.
func ExpandHome(p string) string { return expandHome(p) }

func expandHome(p string) string {
	if strings.HasPrefix(filepath.ToSlash(p), "~/") {
		if h, err := os.UserHomeDir(); err == nil {
			return filepath.Join(h, p[2:])
		}
	}
	return p
}

var unsafeRe = regexp.MustCompile(`[^a-zA-Z0-9._-]`)

func safeName(s string) string { return unsafeRe.ReplaceAllString(s, "_") }

func claudeHook(exe, action string) (string, []string) {
	if runtime.GOOS == "windows" {
		return exe, []string{action}
	}
	// Retain the shell form for older Unix installations.
	return "'" + strings.ReplaceAll(exe, "'", `'\''`) + "' " + action, nil
}

// Info detects runtimes (cached) and lists workspaces.
func (n *Node) Info(ctx context.Context) Info {
	n.infoMu.Lock()
	defer n.infoMu.Unlock()
	if n.info != nil {
		return *n.info
	}
	info := Info{Name: n.cfg.Name, Runtimes: []RuntimeInfo{}, Workspaces: []WorkspaceInfo{}, MaxConcurrent: n.cfg.MaxConcurrent, ForkTurns: true, ReadOnlyTurns: true, Effort: true, ModelCatalog: true}
	names := make([]string, 0, len(n.runtimes))
	for name := range n.runtimes {
		names = append(names, name)
	}
	sort.Strings(names)
	for _, name := range names {
		info.Runtimes = append(info.Runtimes, RuntimeInfo{Name: name, MainTurns: name == "t3" || name == "traecli"})
	}
	if c, ok := n.hub.(*Client); ok && n.localWorkspaces.Load() != nil {
		info.LocalWorkspaces = c.local
		info.ProjectFolders = n.projectAccess()
	}
	info.ProjectDisabled = n.cfg.ProjectFolders.Disabled
	var projects sessionproject.Resolver
	for _, ws := range n.workspaces() {
		info.Workspaces = append(info.Workspaces, WorkspaceInfo{
			Name: ws.Name, Path: ws.Path, Worktree: ws.Worktree, ProjectRoot: projects.Root(ws.Path),
		})
	}
	n.discover(ctx, &info)
	if ctx.Err() == nil {
		n.info = &info
	}
	return info
}

// Serve runs the local hook server until ctx is done.
func (n *Node) Serve(ctx context.Context) error {
	serve, err := n.ListenHooks(ctx)
	if err != nil {
		return err
	}
	return serve()
}

// ListenHooks binds and protects the approval socket before a node accepts
// work. The caller must run the returned function once, until ctx is done.
func (n *Node) ListenHooks(ctx context.Context) (func() error, error) {
	n.mu.Lock()
	defer n.mu.Unlock()
	if n.sock != "" {
		return nil, errors.New("审批服务已启动")
	}
	dir, err := localproc.SocketDir("moki-hook-")
	if err != nil {
		return nil, err
	}
	path := filepath.Join(dir, "hook")
	ln, err := net.Listen("unix", path)
	if err == nil {
		err = localproc.ProtectSocket(path)
	}
	if err != nil {
		if ln != nil {
			ln.Close()
		}
		os.RemoveAll(dir)
		return nil, fmt.Errorf("hook socket: %w", err)
	}
	n.sock = path
	return func() error {
		defer os.RemoveAll(dir)
		defer func() {
			n.mu.Lock()
			if n.sock == path {
				n.sock = ""
			}
			n.mu.Unlock()
		}()
		return n.serveHooks(ctx, ln)
	}, nil
}

func (n *Node) serveHooks(ctx context.Context, ln net.Listener) error {
	srv := &http.Server{Handler: http.HandlerFunc(n.handleHook), ReadHeaderTimeout: 10 * time.Second}
	stop := context.AfterFunc(ctx, func() { _ = srv.Close() })
	defer stop()
	if err := srv.Serve(ln); err != nil && !errors.Is(err, http.ErrServerClosed) {
		return err
	}
	return nil
}

func (n *Node) workspace(name string) (Workspace, bool) {
	for _, ws := range n.workspaces() {
		if ws.Name == name {
			return ws, true
		}
	}
	return Workspace{}, false
}

var taskIDRe = regexp.MustCompile(`^[a-zA-Z0-9-]{4,64}$`)

// prepareWorkdir returns the task's working directory, creating a git
// worktree on branch life-agent/<task> when the workspace asks for it.
func (n *Node) prepareWorkdir(ctx context.Context, ws Workspace, taskID string) (string, error) {
	if !ws.Worktree {
		return ws.Path, nil
	}
	dir, err := filepath.Abs(filepath.Join(n.cfg.DataDir, "worktrees", safeName(ws.Name), taskID))
	if err != nil {
		return "", err
	}
	if _, err := os.Stat(dir); err == nil {
		return dir, nil // follow-up turn
	}
	if err := os.MkdirAll(filepath.Dir(dir), 0o755); err != nil {
		return "", err
	}
	out, err := exec.CommandContext(ctx, "git", "-C", ws.Path, "worktree", "add", "-b", "life-agent/"+taskID, dir).CombinedOutput()
	if err != nil {
		return "", fmt.Errorf("创建 worktree 失败：%v：%s", err, strings.TrimSpace(string(out)))
	}
	return dir, nil
}

// RunTurn starts one turn asynchronously. Events (including EvState
// running → idle/failed/cancelled) are reported through the hub.
func (n *Node) RunTurn(ctx context.Context, req TurnReq) error {
	return n.runTurn(ctx, req, nil)
}

func (n *Node) runTurn(ctx context.Context, req TurnReq, shared *sharedSlot) error {
	if !taskIDRe.MatchString(req.TaskID) {
		return fmt.Errorf("bad task id %q", req.TaskID)
	}
	rt := n.runtimeFor(ctx, req.Runtime, req.Workspace)
	if rt == nil {
		return fmt.Errorf("节点 %s 未启用运行时 %s", n.cfg.Name, req.Runtime)
	}
	ws, ok := n.workspace(req.Workspace)
	if !ok {
		return fmt.Errorf("节点 %s 没有工作区 %s", n.cfg.Name, req.Workspace)
	}
	if !req.WorkspaceTarget.Matches(ws.Path, ws.Worktree) {
		return errors.New("工作区位置或执行方式已变化，请重新选择工作区")
	}
	if err := ws.checkAdded(ctx); err != nil {
		return err
	}
	nativeCLI := req.Runtime == "t3" || req.Runtime == "traecli"
	if req.Runtime == "codex" && req.Effort != "" && !n.SupportsCodexEffort(req.Model, req.Effort) {
		return errors.New("所选模型不支持此思考等级，请重新选择")
	}
	if nativeCLI && (req.ReadOnly || req.ForkFrom != "" || req.Effort != "" || req.Chat != nil) {
		return errors.New("此工具不支持只读复核、分支、推理强度或轻量问答")
	}
	if cli, ok := rt.(*agent.Trae); ok {
		if err := cli.CheckLogin(ctx); err != nil {
			return err
		}
	}
	var agyID string
	if req.Runtime == "agy" {
		if req.ReadOnly || req.ForkFrom != "" {
			return errors.New("agy 不支持只读任务或无交互分支")
		}
		agyID = req.SessionID
	}
	if req.ForkFrom != "" {
		if err := n.validateFork(ctx, req, ws); err != nil {
			return err
		}
	}
	n.mu.Lock()
	if n.paused {
		n.mu.Unlock()
		return errors.New("节点已切换到其他 Hub")
	}
	if _, busy := n.sessions[req.TaskID]; busy {
		n.mu.Unlock()
		return errors.New("任务正在运行，等这一轮结束再继续")
	}
	if agyID != "" {
		if n.agyConnected[agyID] {
			n.mu.Unlock()
			return errors.New("agy 会话已通过 ACP 连接")
		}
		for _, active := range n.sessions {
			if active.agyID == agyID {
				n.mu.Unlock()
				return errors.New("agy 会话已有任务在执行或排队")
			}
		}
	}
	n.sessions[req.TaskID] = &session{agyID: agyID} // reserve
	n.mu.Unlock()

	var released sync.Once
	release := func() {
		released.Do(func() {
			n.mu.Lock()
			delete(n.sessions, req.TaskID)
			n.mu.Unlock()
		})
	}
	if req.DeliveryDir != "" {
		ws.Path, ws.Worktree, ws.added = req.DeliveryDir, false, false
	}
	// An isolated chat has no environment or tools. Avoid creating a Git
	// branch for a greeting. Only the real Codex adapter supports lazy checkout.
	_, nativeCodex := rt.(*agent.Codex)
	lazy := nativeCodex && ws.Worktree && req.Main && !req.ReadOnly && req.Chat != nil && req.SessionID == "" && req.ForkFrom == ""
	var workdir string
	if !lazy {
		dir, err := n.prepareWorkdir(ctx, ws, req.TaskID)
		if err != nil {
			release()
			return err
		}
		workdir = dir
	}
	runCtx, interrupt := context.WithCancelCause(context.Background())
	cancel := func() { interrupt(context.Canceled) }
	finished := make(chan struct{})
	n.mu.Lock()
	hookSocket := n.sock
	n.sessions[req.TaskID] = &session{interrupt: interrupt, finished: finished, agyID: agyID, workdir: workdir, cancel: cancel, readOnly: req.ReadOnly}
	n.mu.Unlock()

	model := req.Model
	if model == "" {
		if req.Runtime == "codex" {
			model = n.cfg.Codex.Model
		} else if req.Runtime == "agy" {
			model = n.cfg.Agy.Model
		} else if req.Runtime == "t3" {
			model = n.cfg.T3.Model
		} else if req.Runtime == "traecli" {
			model = n.cfg.Trae.Model
		} else {
			model = n.cfg.Claude.Model
		}
	}
	spec := agent.Spec{
		TaskID: req.TaskID, Workdir: workdir, Prompt: req.Prompt, ForkFrom: req.ForkFrom, SessionID: req.SessionID, Model: model, Effort: req.Effort, ReadOnly: req.ReadOnly,
		Env: []string{EnvHookSock + "=" + hookSocket, EnvTaskID + "=" + req.TaskID,
			EnvHookTimeout + "=" + n.cfg.Approval.Timeout.String()},
	}
	interactive := req.Interactive && req.ForkFrom == "" && req.DeliveryDir == "" && (req.Runtime == "claude-code" || req.Runtime == "codex")
	if req.Runtime == "claude-code" && (req.ReadOnly || n.cfg.Approval.HasRules()) {
		spec.HookCommand, spec.HookArgs = claudeHook(n.hookExe, "hook")
	}
	if !req.ReadOnly && (req.Runtime == "claude-code" && spec.HookCommand == "" || req.Runtime == "codex" && (req.Main || interactive)) {
		spec.Approve = func(ctx context.Context, tool, input, reason string) bool {
			decision, _ := n.askPermission(ctx, req.TaskID, tool, input, reason)
			return decision == Allow
		}
	}
	if (req.Main || interactive) && !req.ReadOnly && !nativeCLI {
		spec.Chat, spec.Preview = req.Chat, req.Preview
		n.mu.Lock()
		current := n.sessions[req.TaskID]
		n.mu.Unlock()
		if lazy {
			spec.Workdir = ws.Path
			spec.NativeWorkdir = func(ctx context.Context) (string, error) {
				dir, err := n.prepareWorkdir(ctx, ws, req.TaskID)
				if err == nil {
					n.mu.Lock()
					current.workdir = dir
					n.mu.Unlock()
				}
				return dir, err
			}
		}
		spec.PublishInput = func(fn agent.LiveInput) {
			n.mu.Lock()
			defer n.mu.Unlock()
			current.input, current.token = fn, ""
			if fn != nil {
				current.token = newID()
			}
		}
	}
	var completed atomic.Bool
	emit := func(ev agent.Event) {
		if ev.Type == agent.EvResult {
			if _, stopping := context.Cause(runCtx).(*restartStop); stopping && ev.IsError {
				return
			}
			completed.Store(true)
		}
		if ev.Type == agent.EvResult || ev.Type == agent.EvUsage {
			ev.Runtime = req.Runtime
			if ev.Model == "" {
				ev.Model = model
			}
		}
		if req.Runtime == "agy" && ev.Type == agent.EvSession {
			n.mu.Lock()
			n.sessions[req.TaskID].agyID = ev.SessionID
			n.mu.Unlock()
		}
		if ev.At.IsZero() {
			ev.At = time.Now()
		}
		if err := n.hub.SessionEvent(context.Background(), req.TaskID, ev); err != nil {
			slog.Warn("report session event", "task", req.TaskID, "err", err)
		}
	}
	finish := func(ev agent.Event) {
		// Never let a reconnect see neither the session nor its terminal
		// receipt. Direct callbacks can re-enter Node and must run unlocked.
		if _, queued := n.hub.(*Client); queued {
			released.Do(func() {
				n.mu.Lock()
				defer n.mu.Unlock()
				emit(ev)
				delete(n.sessions, req.TaskID)
			})
		} else {
			release()
			emit(ev)
		}
	}
	// Over the concurrency cap the turn waits for a slot; until then the hub
	// keeps the task queued, and Cancel drops it from the line.
	pool := n.workers
	if req.Main {
		pool = n.foreground
	}
	var ticket interface {
		Wait(context.Context) error
		Release()
	}
	var started bool
	if shared != nil {
		ticket, started = shared, shared.started
	} else {
		ticket, started = pool.Reserve()
	}
	if started {
		emit(agent.Event{Type: EvState, Text: StateRunning, Input: workdir})
	}
	go func() {
		defer close(finished)
		defer cancel()
		defer release()
		defer ticket.Release()
		if !started {
			if err := ticket.Wait(runCtx); err != nil {
				if runCtx.Err() != nil || errors.Is(err, context.Canceled) {
					finish(agent.Event{Type: EvState, Text: StateCancelled})
				} else {
					finish(agent.Event{Type: EvState, Text: StateFailed, IsError: true, Input: err.Error()})
				}
				return
			}
			if err := ws.checkAdded(runCtx); err != nil {
				finish(agent.Event{Type: EvState, Text: StateFailed, IsError: true, Input: err.Error()})
				return
			}
			if n.runtimeFor(runCtx, req.Runtime, req.Workspace) == nil {
				finish(agent.Event{Type: EvState, Text: StateFailed, IsError: true, Input: "排队期间工具或授权已变化，请重新检测"})
				return
			}
			emit(agent.Event{Type: EvState, Text: StateRunning, Input: workdir})
		}
		// The source may have resumed while the new task waited for a slot.
		if !started && req.ForkFrom != "" {
			if err := n.validateFork(runCtx, req, ws); err != nil {
				finish(agent.Event{Type: EvState, Text: StateFailed, Input: err.Error()})
				return
			}
		}
		if agyID != "" {
			if err := n.outside.validateAgyResume(runCtx, agyID, workdir); err != nil {
				finish(agent.Event{Type: EvState, Text: StateFailed, Input: err.Error()})
				return
			}
		}
		// The foreground assistant queues default selections separately from
		// explicit levels. Resolve at execution, outside the Hub's team lock,
		// so an earlier queued turn cannot leak its override into this one.
		if nativeCodex && req.Main && spec.SessionID != "" && spec.Effort == "" {
			spec.Effort = n.Models(runCtx, "codex").ResumeEffort(spec.Model)
		}
		err := rt.Run(runCtx, spec, emit)
		if stop, ok := context.Cause(runCtx).(*restartStop); ok {
			if completed.Load() || err == nil {
				if err != nil && !errors.Is(err, context.Canceled) {
					finish(agent.Event{Type: EvState, Text: StateFailed, Input: err.Error()})
				} else {
					finish(agent.Event{Type: EvState, Text: StateIdle})
				}
				return
			}
			n.mu.Lock()
			dir := n.sessions[req.TaskID].workdir
			n.mu.Unlock()
			if err := stop.save(req, dir); err != nil {
				finish(agent.Event{Type: EvState, Text: StateFailed, Input: "重启后无法自动继续：" + err.Error()})
			}
			return
		}
		switch {
		case errors.Is(err, context.Canceled) || errors.Is(runCtx.Err(), context.Canceled):
			finish(agent.Event{Type: EvState, Text: StateCancelled})
		case err != nil:
			finish(agent.Event{Type: EvState, Text: StateFailed, IsError: true, Input: err.Error()})
		default:
			finish(agent.Event{Type: EvState, Text: StateIdle})
		}
	}()
	return nil
}

// Cancel stops a running turn, or drops one still waiting for a slot.
func (n *Node) Cancel(taskID string) error {
	n.mu.Lock()
	s, ok := n.sessions[taskID]
	n.mu.Unlock()
	if !ok || s.cancel == nil {
		return errors.New("任务当前没有在运行")
	}
	s.cancel()
	return nil
}

// Decide answers a pending approval.
func (n *Node) Decide(id string, allow bool, reason string) error {
	n.mu.Lock()
	ch, ok := n.pending[id]
	delete(n.pending, id)
	n.mu.Unlock()
	if !ok {
		return ErrUnknownApproval
	}
	d := Deny
	if allow {
		d = Allow
	}
	ch <- hookResponse{Decision: d, Reason: reason}
	return nil
}

func newID() string {
	var b [8]byte
	_, _ = rand.Read(b[:])
	return hex.EncodeToString(b[:])
}

func (n *Node) handleHook(w http.ResponseWriter, r *http.Request) {
	reply := func(d, reason string) {
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(hookResponse{Decision: d, Reason: reason})
	}
	var req hookRequest
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4<<20)).Decode(&req); err != nil {
		reply(Deny, "无法解析请求")
		return
	}
	n.mu.Lock()
	s, ok := n.sessions[req.TaskID]
	var dir string
	if ok {
		dir = s.workdir
	}
	n.mu.Unlock()
	if !ok {
		reply(Deny, "任务不在运行中")
		return
	}
	if s.readOnly {
		// Never interrupt the user for a read-only agent: allow reads, refuse the rest with a hint.
		reply(approval.DecideReadOnly(req.ToolName, req.ToolInput))
		return
	}
	decision, reason := n.cfg.Approval.WithDefaults().Decide(req.ToolName, req.ToolInput, dir)
	if decision != Ask {
		reply(decision, reason)
		return
	}
	reply(n.askPermission(r.Context(), req.TaskID, req.ToolName, agentInput(req.ToolName, req.ToolInput), reason))
}

func (n *Node) askPermission(ctx context.Context, taskID, tool, input, reason string) (string, string) {
	id := newID()
	ch := make(chan hookResponse, 1)
	n.mu.Lock()
	n.pending[id] = ch
	n.mu.Unlock()
	defer func() {
		n.mu.Lock()
		delete(n.pending, id)
		n.mu.Unlock()
	}()
	// Answer a bit before the hook's own deadline so it never times out open.
	wait := n.cfg.Approval.Timeout - 5*time.Second
	ar := ApprovalReq{ID: id, TaskID: taskID, Tool: tool,
		Input: input, Reason: reason, ExpiresAt: time.Now().Add(wait)}
	if err := n.hub.ApprovalRequest(ctx, ar); err != nil {
		return Deny, "无法提交审批：" + err.Error()
	}
	select {
	case resp := <-ch:
		if resp.Reason == "" {
			resp.Reason = map[string]string{Allow: "已在小刺工作台批准", Deny: "已在小刺工作台拒绝"}[resp.Decision]
		}
		return resp.Decision, resp.Reason
	case <-time.After(wait):
		return Deny, "等待审批超时，已拒绝"
	case <-ctx.Done():
		return Deny, "审批已取消"
	}
}

func agentInput(tool string, in map[string]any) string {
	switch tool {
	case "Bash", "PowerShell":
		if s, ok := in["command"].(string); ok {
			return s
		}
	case "Edit", "Write", "MultiEdit":
		if s, ok := in["file_path"].(string); ok {
			return s
		}
	}
	b, _ := json.Marshal(in)
	if len(b) > 2000 {
		b = append(b[:2000], "…"...)
	}
	return string(b)
}

func (n *Node) validateFork(ctx context.Context, req TurnReq, ws Workspace) error {
	if n.cfg.Outside.Disabled || req.SessionID != "" || !ValidOutsideID(req.ForkFrom) || strings.HasPrefix(req.ForkFrom, "-") || ws.Worktree || ws.Path == "" {
		return errors.New("无效的分支请求")
	}
	for _, o := range n.outside.scan(ctx) {
		if o.Runtime == req.Runtime && o.SessionID == req.ForkFrom && (o.State == OutsideIdle || o.State == OutsideStopped) && o.Cwd == ws.Path {
			n.outside.mu.Lock()
			file := n.outside.files[o.ID]
			n.outside.mu.Unlock()
			if file.stopped {
				entry := readHistoryEntry(file.path, o.Runtime)
				if entry.ID != o.ID || entry.Cwd != ws.Path {
					return errors.New("原会话记录已变化，请刷新后再试")
				}
			}
			if file.path == "" {
				return errors.New("原会话还没有可用于创建分支的历史记录")
			}
			return nil
		}
	}
	return errors.New("会话已变化，请确认它仍空闲且位于原工作区")
}
