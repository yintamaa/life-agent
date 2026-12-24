package main

import (
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"log/slog"
	"net"
	"net/http"
	"net/http/httputil"
	"os"
	"os/signal"
	"path/filepath"
	"slices"
	"strings"
	"syscall"
	"time"

	"github.com/yintamaa/life-agent/internal/config"
	"github.com/yintamaa/life-agent/internal/connector/feishu"
	"github.com/yintamaa/life-agent/internal/extension"
	"github.com/yintamaa/life-agent/internal/node"
	"github.com/yintamaa/life-agent/internal/pairlink"
	"github.com/yintamaa/life-agent/internal/triage"
	"github.com/yintamaa/life-agent/internal/work"
	"github.com/yintamaa/life-agent/pkg/hubupdate"
	"github.com/yintamaa/life-agent/pkg/nodeupdate"
	"github.com/yintamaa/life-agent/web"
)

func hubCommand(args []string) error {
	if len(args) > 0 && (args[0] == "--help" || args[0] == "-h" || args[0] == "help") {
		fmt.Fprintln(os.Stdout, "lifeagent hub status|upgrade|rollback|status-node|reload|upgrade-node|rollback-node [-config config.yaml]\nstatus    查看当前启动器、Hub 和本机 Node\nupgrade   从启动时的安装路径热换 Hub，执行任务继续\nrollback  切回本次运行保留的上一版 Hub，磁盘文件保持不变\nstatus-node  查看实际执行器、配置与仍在执行旧任务的版本\nreload  立即重读节点配置\nupgrade-node / rollback-node  平滑切换或回退执行器，新任务使用切换后的版本")
		return nil
	}
	if len(args) == 0 {
		return errors.New("lifeagent hub status|upgrade|rollback|status-node|reload|upgrade-node|rollback-node [-config config.yaml]")
	}
	switch args[0] {
	case "status-node", "reload", "upgrade-node", "rollback-node":
		return nodeCommand(args, true)
	}
	flags := flag.NewFlagSet("hub", flag.ContinueOnError)
	path := flags.String("config", "config.yaml", "工作台配置文件")
	if err := flags.Parse(args[1:]); err != nil {
		return err
	}
	if flags.NArg() != 0 {
		return errors.New("未知工作台更新参数")
	}
	cfg, err := config.Load(*path)
	if err != nil {
		return err
	}
	ctx, cancel := context.WithTimeout(context.Background(), 4*time.Minute)
	defer cancel()
	status, err := hubupdate.Command(ctx, cfg.DataDir, args[0])
	if status.Supervisor != 0 {
		// Keep the existing "node" identity for clients that track the
		// resident process. Its version can differ from the active executor.
		out := struct {
			hubupdate.Status
			Executor *nodeupdate.Status `json:"executor,omitempty"`
		}{Status: status}
		if status.Node != nil {
			probe, stop := context.WithTimeout(ctx, 3*time.Second)
			executor, _ := nodeupdate.Command(probe, nodeDir(cfg), "status")
			stop()
			if executor.HostPID == status.Node.PID {
				out.Executor = &executor
			}
		}
		_ = json.NewEncoder(os.Stdout).Encode(out)
		if status.Hub != nil && status.Hub.Preview {
			fmt.Fprintln(os.Stderr, "工作台已启用 LIFEAGENT_UX_PREVIEW，本机预览文件会覆盖程序内的页面。请核对实际页面资源。")
		}
	}
	return err
}

func run(cfgPath string, openPage, projectMode, debug bool) error {
	ctx, cancel := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer cancel()
	return launch(ctx, cfgPath, openPage, projectMode, debug)
}

func launch(ctx context.Context, cfgPath string, openPage, projectMode, debug bool) error {
	cfg, err := config.Load(cfgPath)
	if err != nil {
		return err
	}
	if projectMode && !cfg.Node.Outside.Disabled {
		slog.Info("本机外部会话", "显示历史", !cfg.Node.Outside.LiveOnly, "允许直连支持的窗口", cfg.Node.Outside.Control)
	}
	exe, err := os.Executable()
	if err != nil {
		return err
	}
	// Reserve the original address before touching any application data.
	listener, err := net.Listen("tcp", cfg.Listen)
	if err != nil {
		return listenError(err, cfg.Listen, cfgPath, projectMode)
	}
	defer listener.Close()
	if _, err := triage.New(cfg.Triage); err != nil {
		return err
	}
	env := slices.DeleteFunc(os.Environ(), func(kv string) bool {
		return strings.HasPrefix(kv, "LIFEAGENT_GITHUB_TOKEN=") || strings.HasPrefix(kv, feishu.PersonalTokenEnv+"=") ||
			strings.HasPrefix(kv, "LIFEAGENT_UX_PREVIEW=")
	})
	return hubupdate.Supervise(ctx, listener.(*net.TCPListener), hubupdate.Options{
		DataDir: cfg.DataDir, Config: cfgPath, Executable: exe, Open: openPage, Debug: debug, NodeEnabled: cfg.Node.Enabled, NodeEnv: env,
		Validate: func() error {
			next, err := config.Load(cfgPath)
			if err != nil {
				return err
			}
			return checkHostConfig(cfg, next)
		},
	})
}

func runWorker(ctx context.Context, w *hubupdate.Worker) error {
	if w.Debug {
		slog.SetLogLoggerLevel(slog.LevelDebug)
	}
	cfg, err := config.Load(w.Config)
	if err != nil {
		return err
	}
	if cfg.Node.Enabled != w.NodeEnabled {
		return errors.New("本机执行器配置不一致")
	}
	if cfg.Node.DataDir == "" {
		cfg.Node.DataDir = filepath.Join(cfg.DataDir, "node")
	}
	switch w.Role {
	case hubupdate.Node:
		return runLocalNode(ctx, w, cfg)
	case hubupdate.Check:
		w.Entry = web.Entry(web.Embedded())
		if _, err := triage.New(cfg.Triage); err != nil {
			return err
		}
		// Load validates manifests and executable paths without starting
		// connectors or opening the application database.
		if _, err := extension.Load(cfg.Extensions, filepath.Dir(w.Config), cfg.DataDir); err != nil {
			return fmt.Errorf("扩展配置无效: %w", err)
		}
		m := work.New(nil)
		m.Presets = cfg.Agents
		if err := m.ConfigurePacks(filepath.Dir(w.Config), cfg.WorkflowPacks, cfg.WorkflowGrants); err != nil {
			return err
		}
		if w.NodeEnabled {
			status, tr, err := queryLocal(ctx, w)
			if err != nil {
				return err
			}
			defer tr.CloseIdleConnections()
			if err := m.ConfigureDelivery(cfg.DataDir, cfg.Node.Codex.Path, status.Info, cfg.Deliveries); err != nil {
				return err
			}
		}
		return w.Ready()
	case hubupdate.Hub:
		return runHub(ctx, w, cfg)
	}
	return errors.New("未知进程类型")
}

type localStatus struct {
	Active bool
	Info   node.Info
}

func runLocalNode(ctx context.Context, w *hubupdate.Worker, cfg *config.Config) error {
	exe, err := os.Executable()
	if err != nil {
		return err
	}
	n, err := node.New(cfg.Node.Config, nil, exe)
	if err != nil {
		return err
	}
	client, err := node.NewLocalClient(n, filepath.Join(node.ExpandHome(cfg.Node.DataDir), "local-link"), func(ctx context.Context) (net.Conn, error) {
		return (&net.Dialer{}).DialContext(ctx, "unix", filepath.Join(w.SocketDir, "link"))
	})
	if err != nil {
		return err
	}
	defer client.Close()
	updates, err := nodeupdate.Open(nodeDir(cfg), w.Config, exe, w.Installed)
	if err != nil {
		return err
	}
	defer updates.Close()
	embedded, err := pairlink.NewLocalNode(ctx, cfg.DataDir, cfg.Node.Config, exe, n, client, updates.Initial())
	if err != nil {
		return err
	}
	defer embedded.Close()
	defer serveUpdates(ctx, updates, executorTarget{embedded, cfg.ReloadNode})()
	panel := filepath.Join(w.SocketDir, "panel")
	_ = os.Remove(panel)
	ln, err := net.Listen("unix", panel)
	if err != nil {
		return err
	}
	defer ln.Close()
	mux := http.NewServeMux()
	mux.HandleFunc("/api/this-node", embedded.Panel())
	mux.HandleFunc("GET /status", func(rw http.ResponseWriter, r *http.Request) {
		active, info, err := embedded.LocalInfo(r.Context())
		if err != nil {
			http.Error(rw, "执行器未就绪", http.StatusServiceUnavailable)
			return
		}
		_ = json.NewEncoder(rw).Encode(localStatus{Active: active, Info: info})
	})
	srv := &http.Server{Handler: mux, ReadHeaderTimeout: 5 * time.Second}
	defer srv.Close()
	done := make(chan error, 1)
	go func() { done <- srv.Serve(ln) }()
	if err := w.Ready(); err != nil {
		return err
	}
	select {
	case err := <-done:
		return err
	case <-ctx.Done():
		pause, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cancel()
		return client.PauseLocal(pause)
	}
}

func queryLocal(ctx context.Context, w *hubupdate.Worker) (localStatus, *http.Transport, error) {
	ctx, cancel := context.WithTimeout(ctx, 20*time.Second)
	defer cancel()
	tr := &http.Transport{DialContext: func(ctx context.Context, _, _ string) (net.Conn, error) {
		return (&net.Dialer{}).DialContext(ctx, "unix", filepath.Join(w.SocketDir, "panel"))
	}}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, "http://node/status", nil)
	if err != nil {
		return localStatus{}, nil, err
	}
	resp, err := tr.RoundTrip(req)
	if err != nil {
		return localStatus{}, nil, err
	}
	defer resp.Body.Close()
	var status localStatus
	if err := json.NewDecoder(resp.Body).Decode(&status); err != nil {
		return localStatus{}, nil, err
	}
	if resp.StatusCode != http.StatusOK || status.Info.Name == "" {
		return localStatus{}, nil, errors.New("无法核对本机节点")
	}
	return status, tr, nil
}

func connectLocal(ctx context.Context, w *hubupdate.Worker, status localStatus, m *work.Manager) error {
	ready := m.ReserveLocal(status.Info.Name)
	srv := &http.Server{Handler: http.HandlerFunc(m.ServeLocalNode), ReadHeaderTimeout: 5 * time.Second}
	context.AfterFunc(ctx, func() { _ = srv.Close() })
	done := make(chan error, 1)
	go func() { done <- srv.Serve(w.Link) }()
	if status.Active {
		select {
		case <-ready:
		case err := <-done:
			return err
		case <-ctx.Done():
			return ctx.Err()
		case <-time.After(30 * time.Second):
			return fmt.Errorf("等待本机节点对账超时")
		}
	}
	return nil
}

// Only expose the panel, behind the Hub's LocalPanel check. The private
// status route and any authorization headers stay on their original side.
func localPanel(tr *http.Transport, hub *pairlink.Hub) http.HandlerFunc {
	proxy := &httputil.ReverseProxy{Transport: tr, Rewrite: func(r *httputil.ProxyRequest) {
		r.Out.URL.Scheme = "http"
		r.Out.URL.Host = "node"
		r.Out.URL.Path = "/api/this-node"
		r.Out.URL.RawPath, r.Out.URL.RawQuery = "", ""
		r.Out.Host = "node"
		r.Out.Header = http.Header{}
		hub.SetLocalBeacon(r.Out)
		for _, k := range []string{"X-Lifeagent-Admin", "Content-Type"} {
			r.Out.Header.Set(k, r.In.Header.Get(k))
		}
	}}
	return pairlink.LocalNodePanel(proxy)
}
