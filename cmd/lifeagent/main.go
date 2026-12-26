// Command lifeagent supervises a replaceable Hub and a persistent local Node.
package main

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"log/slog"
	"net"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"os/signal"
	"path/filepath"
	"strings"
	"syscall"
	"time"

	"github.com/yintamaa/life-agent/internal/api"
	"github.com/yintamaa/life-agent/internal/config"
	"github.com/yintamaa/life-agent/internal/connector/device"
	"github.com/yintamaa/life-agent/internal/connector/discord"
	"github.com/yintamaa/life-agent/internal/connector/enterprise"
	"github.com/yintamaa/life-agent/internal/connector/feishu"
	"github.com/yintamaa/life-agent/internal/connector/imessage"
	"github.com/yintamaa/life-agent/internal/connector/mail"
	"github.com/yintamaa/life-agent/internal/connector/qq"
	"github.com/yintamaa/life-agent/internal/connector/slack"
	"github.com/yintamaa/life-agent/internal/connector/telegram"
	"github.com/yintamaa/life-agent/internal/connector/wechat"
	"github.com/yintamaa/life-agent/internal/extension"
	"github.com/yintamaa/life-agent/internal/node"
	"github.com/yintamaa/life-agent/internal/node/agyterminal"
	"github.com/yintamaa/life-agent/internal/pairlink"
	"github.com/yintamaa/life-agent/internal/push"
	"github.com/yintamaa/life-agent/internal/store"
	"github.com/yintamaa/life-agent/internal/triage"
	"github.com/yintamaa/life-agent/internal/work"
	connector "github.com/yintamaa/life-agent/pkg/channel"
	"github.com/yintamaa/life-agent/pkg/desktop"
	"github.com/yintamaa/life-agent/pkg/hubupdate"
	"github.com/yintamaa/life-agent/pkg/nodeupdate"
	"github.com/yintamaa/life-agent/web"
)

func main() {
	if len(os.Args) == 2 && os.Args[1] == nodeupdate.WorkerArg {
		if err := node.RunExecutor(); err != nil {
			slog.Error("节点执行器", "err", err)
			os.Exit(1)
		}
		return
	}
	if len(os.Args) > 1 && (os.Args[1] == hubupdate.WorkerArg || os.Args[1] == "hub") {
		var err error
		if os.Args[1] == hubupdate.WorkerArg {
			err = hubupdate.RunWorker(runWorker)
		} else {
			err = hubCommand(os.Args[2:])
		}
		if err != nil {
			slog.Error("工作台", "err", err)
			os.Exit(1)
		}
		return
	}
	if len(os.Args) > 1 && os.Args[1] == "init" {
		initLocal(os.Args[2:])
		return
	}
	if len(os.Args) > 1 && os.Args[1] == "trae" {
		if err := runTrae(os.Args[2:]); err != nil {
			fmt.Fprintln(os.Stderr, err)
			os.Exit(1)
		}
		return
	}
	if len(os.Args) > 1 && os.Args[1] == "t3" {
		if err := runT3(os.Args[2:], os.Stdout, os.Stderr); err != nil {
			fmt.Fprintln(os.Stderr, err)
			os.Exit(1)
		}
		return
	}
	if len(os.Args) > 1 && os.Args[1] == "relay" {
		fs := flag.NewFlagSet("relay", flag.ExitOnError)
		listen := fs.String("listen", "127.0.0.1:7790", "relay behind HTTPS reverse proxy")
		managed := fs.Bool("managed", false, "serve a dedicated public relay for verified device identities (loopback behind HTTPS only)")
		fs.Parse(os.Args[2:])
		secret := os.Getenv("LIFEAGENT_RELAY_SECRET")
		var handler http.Handler
		if *managed {
			host, _, err := net.SplitHostPort(*listen)
			if err != nil || !net.ParseIP(host).IsLoopback() || secret != "" {
				slog.Error("默认中继需独立部署在本机回环地址后方，不能与密钥中继混用")
				os.Exit(1)
			}
			handler = pairlink.ManagedRelay()
		} else if len(secret) < 24 {
			slog.Error("请设置至少 24 字符的 LIFEAGENT_RELAY_SECRET")
			os.Exit(1)
		} else {
			handler = pairlink.Relay(secret)
		}
		srv := &http.Server{Addr: *listen, Handler: handler, ReadHeaderTimeout: 8 * time.Second, MaxHeaderBytes: 16384}
		slog.Info("relay listening", "address", *listen)
		if err := srv.ListenAndServe(); err != nil {
			slog.Error("relay", "err", err)
			os.Exit(1)
		}
		return
	}
	if len(os.Args) > 1 && os.Args[1] == "agy-shell" {
		if err := agyShell(os.Args[2:]); err != nil {
			fmt.Fprintln(os.Stderr, err)
			os.Exit(1)
		}
		return
	}
	if len(os.Args) > 1 && os.Args[1] == "agy" {
		if err := agyterminal.Run(os.Args[2:]); err != nil {
			var exit *exec.ExitError
			if errors.As(err, &exit) {
				os.Exit(exit.ExitCode())
			}
			fmt.Fprintln(os.Stderr, err)
			os.Exit(1)
		}
		return
	}
	if len(os.Args) > 1 && os.Args[1] == "outside-settings" {
		exe, err := os.Executable()
		if err != nil {
			slog.Error("outside-settings", "err", err)
			os.Exit(1)
		}
		fmt.Println(node.OutsideSettings(exe))
		return
	}
	if len(os.Args) > 1 && os.Args[1] == "outside-hook" {
		node.RunOutsideHook(os.Stdin, os.Stdout)
		return
	}
	// `lifeagent hook`: Claude Code PreToolUse hook (approvals). Must never fail open.
	if len(os.Args) > 1 && os.Args[1] == "hook" {
		os.Exit(node.RunHook(os.Stdin, os.Stdout, 0))
	}
	// `lifeagent node -config node.yaml`: standalone node dialing a remote hub.
	if len(os.Args) > 1 && os.Args[1] == "node" {
		if len(os.Args) > 2 && !strings.HasPrefix(os.Args[2], "-") {
			if err := nodeCommand(os.Args[2:], false); err != nil {
				slog.Error("节点", "err", err)
				os.Exit(1)
			}
			return
		}
		fs := flag.NewFlagSet("node", flag.ExitOnError)
		fs.Usage = func() {
			fmt.Println("lifeagent node [status|reload|upgrade|rollback] [-config node.yaml]")
			fs.PrintDefaults()
		}
		path := fs.String("config", "node.yaml", "path to node config")
		port := fs.Int("panel-port", 7789, "local node management port (0 for auto)")
		_ = fs.Parse(os.Args[2:])
		if err := runNode(*path, *port); err != nil {
			slog.Error("fatal", "err", err)
			os.Exit(1)
		}
		return
	}
	if len(os.Args) > 1 && os.Args[1] == "extension" {
		if err := extension.Command(context.Background(), os.Args[2:], os.Stdout); err != nil {
			fmt.Fprintln(os.Stderr, err)
			os.Exit(1)
		}
		return
	}
	cfgPath := flag.String("config", "config.yaml", "path to config file")
	openPage := flag.Bool("open", false, "open the local workbench in a browser")
	agent := flag.String("agent", "", "用独立项目工作台接入 codex、claude、agy、t3 或 traecli，需默认空白配置和 -project")
	model := flag.String("t3-model", "", "T3 中的 Codex 模型 ID")
	project := flag.String("project", "", "可信 Git 根目录，需 -agent")
	debug := flag.Bool("debug", false, "verbose logging")
	defaultUsage := flag.Usage
	flag.Usage = func() {
		fmt.Fprintln(flag.CommandLine.Output(), "首次配置 · lifeagent init --help\n终端直接运行 agy · lifeagent agy-shell --help\n热更新 · lifeagent hub status|upgrade|rollback [-config config.yaml]\nT3 Code 只读历史 · lifeagent t3 --help\nTRAE CLI 安装检查 · lifeagent trae doctor\nTRAE CLI 离线历史 · lifeagent trae --help")
		defaultUsage()
	}
	flag.Parse()
	if flag.NArg() != 0 {
		fmt.Fprintln(os.Stderr, "无法识别启动参数。查看 T3 历史请运行 lifeagent t3 --help，其他选项请运行 lifeagent --help")
		os.Exit(2)
	}
	level := slog.LevelInfo
	if *debug {
		level = slog.LevelDebug
	}
	slog.SetDefault(slog.New(slog.NewTextHandler(os.Stderr, &slog.HandlerOptions{Level: level})))
	if *agent != "" || *project != "" || *model != "" {
		if *cfgPath != "config.yaml" {
			slog.Error("独立项目启动不能指定其他配置")
			os.Exit(2)
		}
		path, err := profileWithModel(*agent, *project, *model)
		if err != nil {
			slog.Error("未启动项目工作台", "err", err)
			os.Exit(1)
		}
		*cfgPath = path
		slog.Info("独立项目工作台，原配置不变。下次使用相同命令继续", "agent", *agent, "config", path)
	}
	if err := run(*cfgPath, *openPage, *agent != "", *debug); err != nil {
		slog.Error("fatal", "err", err)
		os.Exit(1)
	}
}

func listenError(err error, address, cfgPath string, projectMode bool) error {
	if !desktop.AddressInUse(err) {
		return err
	}
	advice := "若确认是自己的原工作台，请等任务结束后在原终端按 Ctrl+C 停止，再重试。若是其他程序或来源不明，不要停止它，也不要改默认 config.yaml。"
	if projectMode {
		// profilePath generates this relative path from a fixed prefix and hex digits.
		advice += fmt.Sprintf("确认该项目工作台未运行，核对独立配置 %s 的项目和工具。只修改该文件的 listen，保留 127.0.0.1 并换用空闲端口（例如 127.0.0.1:7790），之后用 %s -open -config %s 启动。", cfgPath, desktopCLI(), cfgPath)
	} else {
		advice += "若使用独立配置，请先确认同一工作台未运行，核对项目和工具后只调整独立配置的 listen 端口，再用 -config 指定该文件启动。"
	}
	return fmt.Errorf("地址 %s 已被占用。%s %w", address, advice, err)
}

func runHub(parent context.Context, worker *hubupdate.Worker, cfg *config.Config) error {
	cfgPath, openPage, listener := worker.Config, worker.Open, worker.HTTP
	githubToken := os.Getenv("LIFEAGENT_GITHUB_TOKEN")
	if err := os.Unsetenv("LIFEAGENT_GITHUB_TOKEN"); err != nil {
		return err
	}
	tri, err := triage.New(cfg.Triage)
	if err != nil {
		return err
	}
	if err := os.MkdirAll(cfg.DataDir, 0o700); err != nil {
		return err
	}
	st, err := store.Open(filepath.Join(cfg.DataDir, "lifeagent.db"), tri)
	if err != nil {
		return err
	}
	defer st.Close()

	var conns []connector.Connector
	plugins, err := extension.Load(cfg.Extensions, filepath.Dir(cfgPath), cfg.DataDir)
	if err != nil {
		return fmt.Errorf("extensions: %w", err)
	}
	for _, plug := range plugins {
		conns = append(conns, plug)
	}
	if cfg.WeChat.Enabled {
		conns = append(conns, wechat.New(cfg.WeChat))
	}
	if cfg.Feishu.Enabled && cfg.Feishu.Personal != nil {
		personal, err := feishu.NewPersonal(cfg.Feishu)
		if err != nil {
			return err
		}
		// Agent subprocesses must not inherit the hub's messaging credential.
		if err := os.Unsetenv(feishu.PersonalTokenEnv); err != nil {
			return err
		}
		conns = append(conns, personal)
	} else if cfg.Feishu.Enabled {
		slog.Warn("未启用旧版飞书消息源，请在 extensions 中配置飞书连接器")
	}
	if cfg.QQ.Enabled {
		conns = append(conns, qq.New(cfg.QQ))
	}
	if cfg.Discord.Enabled {
		conns = append(conns, discord.New(cfg.Discord))
	}
	if cfg.WeCom.Enabled {
		conns = append(conns, enterprise.NewWeCom(cfg.WeCom, st))
	}
	if cfg.DingTalk.Enabled {
		conns = append(conns, enterprise.NewDingTalk(cfg.DingTalk, st))
	}
	if cfg.Telegram.Enabled {
		conns = append(conns, telegram.New(cfg.Telegram, st))
	}
	if cfg.Slack.Enabled {
		conns = append(conns, slack.New(cfg.Slack, st))
	}
	if cfg.IMessage.Enabled {
		conns = append(conns, imessage.New(cfg.IMessage))
	}
	for _, a := range cfg.Mail {
		conns = append(conns, mail.New(a))
	}
	var dev *device.Receiver
	if cfg.Device.Enabled {
		dev = device.New(cfg.Device)
		conns = append(conns, dev.Connectors()...)
	}

	byID := map[string]connector.Connector{}
	stats := map[string]*connector.Status{}
	files := web.Dist()
	worker.Entry = web.Entry(files)
	worker.Preview = web.PreviewEnabled(files)
	srv := api.NewServer(st, byID, stats, files)
	srv.GitHubToken = githubToken
	srv.Auth = api.NewAuthenticator(cfg.Auth)
	srv.Device = dev
	if host, _, _ := net.SplitHostPort(cfg.Listen); host != "127.0.0.1" && host != "localhost" && host != "::1" && len(cfg.Auth.Tokens) == 0 {
		slog.Warn("listen 不是本机回环地址，且未配置 auth.tokens：非本机请求都会被拒绝。推荐保持 127.0.0.1 + tailscale serve", "listen", cfg.Listen)
	}
	st.OnChange = srv.Notify
	for _, c := range conns {
		byID[c.ID()] = c
		id := c.ID()
		stats[id] = connector.NewStatus(c, func() { srv.Notify(id) })
	}

	ctx, stop := context.WithCancel(parent)
	srv.Draining = ctx.Done()
	defer stop()

	// Restore pending inputs before accepting replayed node receipts.
	srv.Work = work.New(st)
	if err := srv.Work.RestorePendingInputs(ctx); err != nil {
		return err
	}
	srv.Work.SetReasoning(cfg.Reasoning)
	srv.EditSettings = config.Editor(cfgPath, cfg, config.Live{
		Triage: st.SetTriage, Reasoning: srv.Work.SetReasoning, Node: nodeSettings(ctx, cfg),
	})
	if err := srv.Work.RecoverWorkflowReplies(ctx); err != nil {
		return fmt.Errorf("recover workflow replies: %w", err)
	}
	srv.Work.Presets = cfg.Agents
	if err := srv.Work.ConfigurePacks(filepath.Dir(cfgPath), cfg.WorkflowPacks, cfg.WorkflowGrants); err != nil {
		return fmt.Errorf("workflow packs: %w", err)
	}
	srv.Work.Team = cfg.Team
	srv.Work.Assistant = cfg.Assistant
	srv.Work.OnOutside = func() { srv.Notify("outside") }
	srv.Work.OnNodes = func() { srv.Notify("nodes") }
	if !cfg.Push.Disabled {
		ps, err := push.New(st, cfg.DataDir, cfg.Push.Subject)
		if err != nil {
			return fmt.Errorf("push: %w", err)
		}
		srv.Push = ps
		srv.Feed = push.NewFeed()
		go ps.Run(ctx)
		srv.Work.OnNotice = func(n work.Notice) {
			pn := noticeToPush(n)
			srv.Feed.Publish(pn) // Android app (long connection, no FCM needed)
			ps.Notify(pn)        // browsers / PWA (Web Push)
		}
	}
	var panelTransport *http.Transport
	var localName string
	if cfg.Node.Enabled {
		status, tr, err := queryLocal(ctx, worker)
		if err != nil {
			return fmt.Errorf("本机执行器状态: %w", err)
		}
		defer tr.CloseIdleConnections()
		localName = status.Info.Name
		if !status.Info.LocalWorkspaces {
			srv.WorkspaceRegistry = node.NewWorkspaceRegistry(localName, cfg.Node.DataDir)
		}
		if err := srv.Work.ConfigureDelivery(cfg.DataDir, cfg.Node.Codex.Path, status.Info, cfg.Deliveries); err != nil {
			return err
		}
		panelTransport = tr
		if err := connectLocal(ctx, worker, status, srv.Work); err != nil {
			return fmt.Errorf("本机执行器连接: %w", err)
		}
		if cfg.Node.Codex.Enabled && byID[extension.LarkxSource] != nil {
			srv.RunInboxTriage(ctx, srv.Work.LocalModels, cfg.Node.Codex.Path, cfg.Node.Codex.Model)
		}
	}
	name, _ := os.Hostname()
	hub, err := pairlink.NewHub(ctx, cfg.DataDir, name, srv.Work.ServePairedNode)
	if err != nil {
		return err
	}
	if localName != "" {
		hub.ReserveLocal(localName)
	}
	go srv.Work.RunAssistant(ctx)
	go srv.Work.RunAutomation(ctx)
	go srv.Work.RunQuotaUpdates(ctx)
	go srv.RunStudio(ctx)
	defer func() {
		stop()
		for _, m := range srv.Controls {
			m.Close()
		}
	}()
	for _, c := range conns {
		source, ok := c.(*extension.Archive)
		if !ok {
			continue
		}
		control, err := connector.Manage(ctx, c, stats[c.ID()], st, source.Enabled)
		if err != nil {
			return err
		}
		srv.Controls[c.ID()] = control
	}
	for _, c := range conns {
		if srv.Controls[c.ID()] != nil {
			continue
		}
		go func(c connector.Connector) {
			slog.Info("connector start", "source", c.ID())
			if err := c.Run(ctx, st, stats[c.ID()]); err != nil && !errors.Is(err, context.Canceled) {
				slog.Error("connector stopped", "source", c.ID(), "err", err)
				stats[c.ID()].Fail(err)
			}
		}(c)
	}
	// Surface connector errors in the log as they change.
	go logStatusErrors(ctx, stats)

	srv.ConnectionChecks = hub.ConnectionChecks
	srv.WorkspaceName = hub.WorkspaceName
	srv.WorkspaceScope = hub.WorkspaceScope
	hub.ConfigureNetwork(srv.PhoneHandler())
	worker.BeforeUpgrade = func() error {
		return srv.PrepareUpgrade(func() error { return srv.Work.PrepareHubUpgrade(hub.PrepareUpgrade) })
	}
	mux := http.NewServeMux()
	mux.HandleFunc("GET /link/direct", hub.Direct)
	pairing := srv.TrackWrites(api.LocalPanel(hub.Panel()))
	mux.Handle("/pairing", pairing)
	mux.Handle("/api/pairing", pairing)
	if panelTransport != nil {
		mux.Handle("/api/this-node", srv.TrackWrites(api.LocalPanel(localPanel(panelTransport, hub))))
	}
	mux.Handle("/", srv.Handler())
	hs := &http.Server{Addr: cfg.Listen, Handler: mux, ReadHeaderTimeout: 10 * time.Second}
	drained := make(chan struct{})
	go func() {
		defer close(drained)
		<-ctx.Done()
		sh, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		_ = hs.Shutdown(sh)
	}()
	if err := worker.Ready(); err != nil {
		return err
	}
	base := "http://" + listener.Addr().String()
	slog.Info("listening", "url", base, "connectors", len(conns))
	if openPage && listener.Addr().(*net.TCPAddr).IP.IsLoopback() {
		go func() {
			page := base + "/#/today"
			if err := desktop.OpenWorkbench(ctx, page); err != nil && ctx.Err() == nil {
				slog.Warn("请手动打开工作台", "url", page)
			}
		}()
	}
	if err := hs.Serve(listener); err != nil && !errors.Is(err, http.ErrServerClosed) {
		return err
	}
	if ctx.Err() != nil {
		<-drained
	}
	return nil
}

func logStatusErrors(ctx context.Context, stats map[string]*connector.Status) {
	last := map[string]string{}
	t := time.NewTicker(5 * time.Second)
	defer t.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-t.C:
			for id, s := range stats {
				snap := s.Snapshot()
				if snap.Error != last[id] {
					if snap.Error != "" {
						slog.Warn("connector error", "source", id, "state", snap.State, "err", snap.Error)
					} else {
						slog.Info("connector recovered", "source", id)
					}
					last[id] = snap.Error
				}
			}
		}
	}
}

func runNode(path string, port int) error {
	cfg, err := config.LoadNode(path)
	if err != nil {
		return err
	}
	exe, err := os.Executable()
	if err != nil {
		return err
	}
	ln, err := net.Listen("tcp", fmt.Sprintf("127.0.0.1:%d", port))
	if err != nil && port == 7789 {
		ln, err = net.Listen("tcp", "127.0.0.1:0")
	}
	if err != nil {
		return err
	}
	defer ln.Close()
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	base := *cfg
	if cfg.HubURL == "" {
		if cfg.Token != "" {
			return errors.New("配置 token 时必须同时指定 hub_url")
		}
		cfg.HubURL = pairlink.LocalHub
	}
	updates, err := nodeupdate.Open(cfg.DataDir, path, exe, exe)
	if err != nil {
		return err
	}
	defer updates.Close()
	n, err := pairlink.NewNode(ctx, cfg.Config, exe, cfg.HubURL, cfg.Token, updates.Initial())
	if err != nil {
		return err
	}
	defer n.Close()
	defer serveUpdates(ctx, updates, executorTarget{n, base.ReloadNode})()
	mux := http.NewServeMux()
	mux.HandleFunc("/pairing", api.LocalPanel(n.Panel()))
	mux.HandleFunc("/api/pairing", api.LocalPanel(n.Panel()))
	srv := http.Server{Handler: mux, ReadHeaderTimeout: 10 * time.Second}
	slog.Info("node management", "url", "http://"+ln.Addr().String()+"/pairing")
	go func() { <-ctx.Done(); srv.Close() }()
	if err := srv.Serve(ln); err != nil && !errors.Is(err, http.ErrServerClosed) {
		return err
	}
	return nil
}

// noticeToPush turns a work notice into a device notification. Approvals are
// urgent and carry allow/deny actions; the tag makes a newer notice for the
// same task replace the older one instead of piling up.
func noticeToPush(n work.Notice) push.Notification {
	switch n.Kind {
	case "outside":
		return push.Notification{Title: n.Title, Body: n.Body, Kind: n.Kind, Urgent: true, Tag: "outside-" + n.ID, URL: "#/xiaoci?agent=" + url.QueryEscape(n.TaskID)}
	case "assistant_done":
		return push.Notification{Title: "小刺验收通过 · " + n.Title, Body: n.Body, Kind: n.Kind,
			Tag: "note-" + n.TaskID, URL: "#/xiaoci", Data: map[string]string{"task_id": n.TaskID}}
	case "assistant":
		return push.Notification{Title: "小刺需要你 · " + n.Title, Body: n.Body, Kind: n.Kind, Urgent: true,
			Tag: "note-" + n.TaskID, URL: "#/xiaoci", Data: map[string]string{"task_id": n.TaskID}}
	case "approval":
		return push.Notification{
			Title: "需要审批 · " + n.Title, Body: n.Body, Kind: n.Kind, Urgent: true,
			Tag: "approval-" + n.ID, URL: "#/todo?t=" + n.TaskID,
			Data:    map[string]string{"approval_id": n.ID, "task_id": n.TaskID},
			Actions: []push.Action{{Action: "allow", Title: "允许"}, {Action: "deny", Title: "拒绝"}},
		}
	case "team_plan":
		return push.Notification{Title: "计划待确认 · " + n.Title, Body: n.Body, Kind: n.Kind, Tag: "task-" + n.TaskID,
			URL: "#/todo?t=" + n.TaskID, Data: map[string]string{"task_id": n.TaskID}}
	case "task_failed":
		return push.Notification{Title: "任务失败 · " + n.Title, Body: n.Body, Kind: n.Kind, Tag: "task-" + n.TaskID,
			URL: "#/todo?t=" + n.TaskID, Data: map[string]string{"task_id": n.TaskID}}
	default:
		return push.Notification{Title: "任务完成 · " + n.Title, Body: n.Body, Kind: n.Kind, Tag: "task-" + n.TaskID,
			URL: "#/todo?t=" + n.TaskID, Data: map[string]string{"task_id": n.TaskID}}
	}
}
