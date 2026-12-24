// Package extension hosts explicitly trusted local Persona process extensions.
// It is a protocol boundary, not an OS sandbox. No process is started by Inspect.
package extension

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"runtime"
	"slices"
	"sort"
	"strings"
	"sync/atomic"
	"time"

	"github.com/yintamaa/life-agent/pkg/toolcmd"
)

const protocol = 1

var validID = regexp.MustCompile("^[a-z0-9][a-z0-9_-]{0,63}$")

type Config struct {
	OutboundBindings map[string]string `yaml:"outbound_bindings"`
	Editable         []string          `yaml:"editable_settings"`
	StructuredQR     bool              `yaml:"structured_qr"`
	LoginHosts       []string          `yaml:"login_hosts"`
	Managed          bool              `yaml:"managed"`
	Enabled          bool              `yaml:"enabled"`
	Dir              string            `yaml:"dir"`
	Connector        string            `yaml:"connector"`
	Settings         map[string]any    `yaml:"settings"`
}

type manifest struct {
	ManifestVersion int                        `json:"manifest_version"`
	ID              string                     `json:"id"`
	Name            string                     `json:"name"`
	Version         string                     `json:"version"`
	Engines         Engines                    `json:"engines"`
	Runtime         Runtime                    `json:"runtime"`
	Contributes     map[string]json.RawMessage `json:"contributes"`
	Permissions     json.RawMessage            `json:"permissions"`
	Configuration   struct {
		Properties map[string]json.RawMessage `json:"properties"`
	} `json:"configuration"`
}

type Report struct {
	ID              string          `json:"id"`
	Version         string          `json:"version"`
	RequiresPersona string          `json:"requires_persona,omitempty"`
	Permissions     json.RawMessage `json:"requested_permissions,omitempty"`
	Executable      bool            `json:"executable_available"`
	Contributions   []string        `json:"declared_points"`
	Connector       ConnectorItem   `json:"connector"`
	Supported       []string        `json:"supported_connector_capabilities"`
	State           string          `json:"state,omitempty"`
	Tools           []ConnectorTool `json:"tools,omitempty"`
}

type Package struct {
	messaging    []string
	bindings     map[string]string
	manualSend   bool
	fields       []Setting
	structuredQR bool
	hosts        []string
	session      *session
	Report
	dir      string
	runtime  Runtime
	settings map[string]any
}

func Inspect(cfg Config) (*Package, error) {
	if cfg.Dir == "" {
		return nil, errors.New("扩展目录不能为空")
	}
	dir, err := filepath.Abs(cfg.Dir)
	if err != nil {
		return nil, err
	}
	f, err := os.Open(filepath.Join(dir, "persona-extension.json"))
	if err != nil {
		return nil, err
	}
	defer f.Close()
	b, err := io.ReadAll(io.LimitReader(f, 2<<20+1))
	var m manifest
	if err != nil || len(b) > 2<<20 || json.Unmarshal(b, &m) != nil || !validID.MatchString(m.ID) || m.Version == "" || m.ManifestVersion != 1 {
		return nil, errors.New("Persona 扩展清单无效或版本不支持")
	}
	for _, v := range []int{m.Engines.PluginProtocol, m.Engines.ExtensionProtocol} {
		if v != 0 && v != protocol {
			return nil, fmt.Errorf("%s 要求不支持的扩展协议 %d", m.ID, v)
		}
	}
	pkg := &Package{Report: Report{ID: m.ID, Version: m.Version, RequiresPersona: m.Engines.Persona}, dir: dir, runtime: m.Runtime, settings: map[string]any{}}
	pkg.Supported = []string{}
	pkg.Permissions = m.Permissions
	// Only the LarkAgentX connector has a typed messaging adapter. Do
	// not enable arbitrary HTTP plugins or proxy paths chosen by a client.
	if m.ID == "larkx" && m.Runtime.HTTP {
		var sources []struct {
			ID           string
			Capabilities []string
		}
		if json.Unmarshal(m.Contributes["messaging"], &sources) == nil && len(sources) == 1 && sources[0].ID == "larkx" {
			pkg.messaging = sources[0].Capabilities
		}
	}
	_, execErr := pkg.executable()
	pkg.Executable = execErr == nil
	for name := range m.Contributes {
		pkg.Contributions = append(pkg.Contributions, name)
	}
	sort.Strings(pkg.Contributions)
	var items []ConnectorItem
	if raw, ok := m.Contributes["connectors"]; ok && json.Unmarshal(raw, &items) != nil {
		return nil, errors.New("扩展 connectors 声明无效")
	}
	if len(items) == 0 && cfg.Connector == "" {
		// Static inspection also works for packages without a runnable connector.
		return pkg, nil
	}
	for _, item := range items {
		if cfg.Connector != "" && item.ID != cfg.Connector {
			continue
		}
		if pkg.Connector.ID != "" || !validID.MatchString(item.ID) {
			return nil, errors.New("需要选择唯一有效的 connector")
		}
		pkg.Connector = item
	}
	if pkg.Connector.ID == "" {
		return nil, errors.New("扩展没有配置指定的 connector")
	}
	for _, name := range []string{"status", "tools", "events", "archive"} {
		if slices.Contains(pkg.Connector.Capabilities, name) {
			pkg.Supported = append(pkg.Supported, name)
		}
	}
	if len(cfg.OutboundBindings) != 0 {
		if !slices.Contains(pkg.Connector.Capabilities, "outbound_send") {
			return nil, errors.New("插件未声明 outbound_send")
		}
		for target, key := range cfg.OutboundBindings {
			if target == "" || target == "*" || strings.TrimSpace(target) != target || strings.TrimSpace(key) == "" || key == "*" {
				return nil, errors.New("outbound_bindings 需要精确会话和发送选项")
			}
		}
		pkg.bindings = cfg.OutboundBindings
		pkg.Supported = append(pkg.Supported, "outbound_send")
	} else if cfg.OutboundBindings == nil && pkg.ID == "larkx" && pkg.Connector.ID == "larkx" &&
		slices.Contains(pkg.Connector.Capabilities, "outbound_send") {
		// An explicit map, including {}, overrides the default manual flow.
		pkg.manualSend = true
		pkg.Supported = append(pkg.Supported, "outbound_send")
	}
	pkg.structuredQR = cfg.StructuredQR
	if len(cfg.LoginHosts) > 0 || cfg.StructuredQR {
		if !slices.Contains(pkg.Connector.Capabilities, "login") {
			return nil, errors.New("插件没有声明 login")
		}
		pkg.hosts = cfg.LoginHosts
		pkg.session = &session{}
		pkg.Supported = append(pkg.Supported, "login")
	}
	for k, v := range m.Configuration.Properties {
		var prop struct {
			Default json.RawMessage `json:"default"`
		}
		if json.Unmarshal(v, &prop) == nil && prop.Default != nil {
			pkg.settings[k] = prop.Default
		}
	}
	for k, v := range cfg.Settings {
		pkg.settings[k] = v
	}
	for _, key := range cfg.Editable {
		var prop property
		if json.Unmarshal(m.Configuration.Properties[key], &prop) != nil {
			return nil, fmt.Errorf("配置 %s 未声明或格式不支持", key)
		}
		if err := pkg.publish(key, prop); err != nil {
			return nil, fmt.Errorf("配置 %s: %w", key, err)
		}
	}
	return pkg, nil
}

func (p *Package) executable() (string, error) {
	r := p.runtime
	if r.Mode != "" && r.Mode != "process" || (r.HTTP && len(p.messaging) == 0) || len(r.Env) > 0 || r.RPC != "" && r.RPC != "stdio" {
		return "", errors.New("仅支持本地标准输入输出进程，不支持自定义运行环境或未适配的 HTTP 接口")
	}
	var name string
	if json.Unmarshal(r.Command, &name) != nil {
		var platforms map[string]string
		if json.Unmarshal(r.Command, &platforms) != nil {
			return "", errors.New("未找到扩展启动命令")
		}
		name = platforms[runtime.GOOS+"-"+runtime.GOARCH]
	}
	if !filepath.IsLocal(name) {
		return "", errors.New("扩展程序必须是包内当前平台的文件")
	}
	dir, err := filepath.EvalSymlinks(p.dir)
	if err != nil {
		return "", err
	}
	path, err := filepath.EvalSymlinks(filepath.Join(dir, name))
	if err != nil {
		return "", err
	}
	rel, err := filepath.Rel(dir, path)
	if err != nil || !filepath.IsLocal(rel) {
		return "", errors.New("扩展程序超出包目录")
	}
	info, err := os.Stat(path)
	if err != nil || !toolcmd.Native(info) {
		return "", errors.New("扩展程序不可执行")
	}
	return path, nil
}

type process struct {
	*peer
	cmd          *exec.Cmd
	stdin        io.WriteCloser
	exit         chan struct{}
	changed      chan struct{}
	contribution string
	socket       string
	writable     atomic.Pointer[outboundAccess]
}

// Each connection owns its child, request ids and events. Close the pipe for
// cooperative exit, then force termination even if the child ignores EOF.
func (s *process) close() {
	_ = s.stdin.Close()
	select {
	case <-s.exit:
	case <-time.After(2 * time.Second):
		_ = s.cmd.Process.Kill()
		<-s.exit
	}
}

func (s *process) invoke(ctx context.Context, method string, params, out any) error {
	ctx, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()
	// A child may stop reading stdin while a large request is being written.
	// Only a deadline breaks the transport. Ordinary request cancellation
	// must not stop a shared process (for example, a closed image preview).
	timer := time.AfterFunc(15*time.Second, func() { _ = s.cmd.Process.Kill() })
	defer timer.Stop()
	err := s.call(ctx, method, params, out)
	if err == nil {
		return nil
	}
	if ctx.Err() != nil {
		return ctx.Err()
	}
	// A third party's error might contain an account, a body or a credential.
	return fmt.Errorf("扩展调用 %s 失败", method)
}

func (p *Package) start(ctx context.Context, data string) (*process, error) {
	path, err := p.executable()
	if err != nil {
		return nil, err
	}
	data, err = filepath.Abs(data)
	if err != nil {
		return nil, err
	}
	if err = os.MkdirAll(data, 0700); err != nil {
		return nil, err
	}
	cmd := exec.Command(path, p.runtime.Args...)
	cmd.Dir = p.dir
	cmd.Env = []string{"PATH=" + os.Getenv("PATH"), "HOME=" + data, "LANG=en_US.UTF-8", "PERSONA_EXTENSION_DATA=" + data, "PYTHONDONTWRITEBYTECODE=1"}
	return p.open(ctx, cmd, data, nil)
}

func (p *Package) open(ctx context.Context, cmd *exec.Cmd, data string, load func() any) (*process, error) {
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	var socket string
	if len(p.messaging) > 0 && p.Connector.ID == "larkx" && runtime.GOOS != "windows" {
		dir, err := os.MkdirTemp("", "la-")
		if err != nil {
			return nil, err
		}
		socket = filepath.Join(dir, "m")
		cmd.Env = append(cmd.Env, "PERSONA_EXTENSION_SOCKET="+socket)
	}
	started := false
	defer func() {
		if !started && socket != "" {
			cleanupMessaging(socket)
		}
	}()
	in, err := cmd.StdinPipe()
	if err != nil {
		return nil, err
	}
	out, writer := io.Pipe()
	cmd.Stdout = writer
	cmd.WaitDelay = time.Second
	if err := cmd.Start(); err != nil {
		in.Close()
		out.Close()
		writer.Close()
		return nil, err
	}
	started = true
	s := &process{socket: socket, peer: newPeer(in), cmd: cmd, stdin: in, changed: make(chan struct{}, 1), exit: make(chan struct{}), contribution: p.Connector.ID}
	s.onRequest = func(_ context.Context, method string, params json.RawMessage) (any, error) {
		var scope ConnectorParams
		if json.Unmarshal(params, &scope) == nil && scope.Contribution == s.contribution {
			if p.session != nil {
				return p.session.request(method, params)
			}
			if method != "connector.secrets.load" {
				return nil, &Error{Message: "not granted", Code: "permission_denied"}
			}
			if load != nil {
				return load(), nil
			}
			return struct{}{}, nil // no credential store in this host
		}
		return nil, &Error{Message: "not granted", Code: "permission_denied"}
	}
	s.onEvent = func(name string, raw json.RawMessage) {
		var e ConnectorParams
		if name == "connector.changed" && slices.Contains(p.Supported, "events") && json.Unmarshal(raw, &e) == nil && e.Contribution == s.contribution {
			s.wake()
		}
	}
	go func() {
		defer out.Close()
		_ = s.serve(ctx, out)
	}()
	go func() {
		_ = cmd.Wait()
		if socket != "" {
			cleanupMessaging(socket)
		}
		_ = writer.Close()
		close(s.exit)
	}()
	if err := p.handshake(ctx, s, data); err != nil {
		s.close()
		return nil, err
	}
	return s, nil
}

func (p *Package) handshake(ctx context.Context, s *process, data string) error {
	var remote manifest
	if err := s.invoke(ctx, "manifest", struct{}{}, &remote); err != nil {
		return err
	}
	if remote.ID != p.ID || remote.Version != p.Version {
		return errors.New("扩展程序与清单身份不符")
	}
	info := ExtensionInfo{ID: p.ID, Version: p.Version, Dir: p.dir, DataDir: data}
	req := map[string]any{"protocol": protocol, "extension": info, "plugin": info,
		"hub":    HubInfo{Role: "center", Locale: "zh-Hans", Timezone: "UTC", ExtensionPoints: map[string]int{"connectors": 2}},
		"active": map[string][]string{"connectors": {s.contribution}}, "config": p.settings, "granted": struct{}{}}
	var init InitializeResult
	if err := s.invoke(ctx, "initialize", req, &init); err != nil {
		return err
	}
	if init.ID != p.ID || init.Version != p.Version || init.Protocol != protocol {
		return errors.New("扩展初始化返回的身份或协议版本不符")
	}
	return s.invoke(ctx, "ping", struct{}{}, nil)
}
