package pairlink

import (
	"context"
	"errors"
	"log/slog"
	"maps"
	"net/http"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/gorilla/websocket"
	"github.com/yintamaa/life-agent/internal/node"
	"github.com/yintamaa/life-agent/pkg/nodeupdate"
	"github.com/yintamaa/life-agent/pkg/pairing"
)

const LocalHub = "http://127.0.0.1:7788"

type Node struct {
	image       *nodeupdate.Image
	localClient *node.Client
	base        node.Config
	browser     *browser
	host        *Hub
	local       *node.Node
	attach      func(bool)
	self        string
	*state
	ctx                context.Context
	cfg                node.Config
	exe, legacy, token string
	running            *runtime
	dial               func(context.Context, string, string, string, string, bool) (*websocket.Conn, error)
}
type runtime struct {
	fleet *node.Fleet
	paths *nodePaths
	*node.Client
	n      *node.Node
	cancel context.CancelFunc
	wg     sync.WaitGroup
}

func NewNode(ctx context.Context, cfg node.Config, exe, url, token string, image ...*nodeupdate.Image) (*Node, error) {
	return newNode(ctx, cfg, exe, url, token, nil, nil, "", nil, image...)
}

// NewEmbedded retains the in-process node and all its native capabilities
// until an explicit switch. Remote work uses an isolated node and outbox.
func (h *Hub) NewEmbedded(cfg node.Config, exe string, local *node.Node, attach func(bool)) (*Node, error) {
	h.ReserveLocal(local.Name())
	n, err := newNode(h.ctx, cfg, exe, "", "", local, attach, h.id.ID, nil)
	if err == nil {
		n.host = h
	}
	return n, err
}

func newNode(ctx context.Context, cfg node.Config, exe, url, token string, local *node.Node, attach func(bool), self string, client *node.Client, image ...*nodeupdate.Image) (*Node, error) {
	base := cfg
	role := "node"
	if local != nil {
		role = "embedded"
	}
	s, err := open(cfg.DataDir, role)
	if err != nil {
		return nil, err
	}
	cfg.Workspaces = slices.Clone(cfg.Workspaces)
	sample, err := node.New(cfg, nil, exe)
	if err != nil {
		return nil, err
	}
	cfg.Name = sample.Name()
	if local != nil && cfg.Name == "local" {
		cfg.Name = "node-" + s.id.ID[:8]
	}
	n := &Node{base: base, localClient: client, dial: dialTransport, state: s, ctx: ctx, cfg: cfg, exe: exe, legacy: url, token: token, local: local, attach: attach, self: self}
	if len(image) > 0 {
		n.image = image[0]
	}
	if local != nil {
		if n.data.Active == "" {
			n.data.Active = "local"
		}
		if n.data.Active != "local" {
			if err := local.PauseForHubChange(func() error { return nil }); err != nil {
				return nil, err
			}
		}
	}
	if n.data.Active == "" && url != "" {
		n.data.Active = "legacy"
	}
	p := n.selected(n.data.Active)
	if p.ID != "" {
		rt, err := n.prepare(p)
		if err != nil {
			return nil, err
		}
		if err := n.start(rt); err != nil {
			return nil, err
		}
	}
	return n, nil
}
func (n *Node) Panel() http.HandlerFunc { return management(n, false) }
func (n *Node) selected(id string) Peer {
	if id == "local" && n.local != nil {
		return Peer{ID: "local", Name: "本机 Hub"}
	}
	if id == "legacy" && n.legacy != "" {
		if n.legacy == LocalHub {
			return Peer{ID: id, Name: "本机 Hub"}
		}
		return Peer{ID: id, Name: "原配置 · " + n.legacy}
	}
	return n.data.Peers[id]
}
func (n *Node) view() View {
	n.Lock()
	defer n.Unlock()
	n.prune()
	v := View{Role: "node", PersonalNode: true, DefaultRelay: n.defaultAddress, Name: n.cfg.Name, ShortID: n.id.ID[:10], Active: n.data.Active, Status: "未连接"}
	if n.browser != nil {
		v.Nearby = n.browser.list.Live(time.Now())
	}
	if n.running != nil {
		v.Status = "连接中，离线时自动重试"
		if n.running.Client == nil || n.running.Online() {
			v.Status = "已连接"
		}
		if n.running.paths != nil {
			v.Checks = n.running.paths.view(v.Status == "已连接")
		}
	}
	if n.local != nil {
		v.Embedded = true
		v.Peers = append(v.Peers, n.selected("local"))
	}
	if n.legacy != "" {
		v.Peers = append(v.Peers, n.selected("legacy"))
	}
	for _, p := range n.data.Peers {
		v.Peers = append(v.Peers, p)
	}
	for _, q := range n.pending {
		if q.Personal == "" {
			q.Verify = q.Verify[6:]
		}
		v.Requests = append(v.Requests, q)
	}
	return v
}
func (n *Node) connect(ctx context.Context, p Peer, op, code string) (*pairing.Channel, hello, error) {
	return n.openChannel(ctx, p, op, code, nil)
}

type personalSelection struct {
	row     pairing.Nearby
	binding personalBinding
}

func (n *Node) openChannel(ctx context.Context, p Peer, op, code string, selection *personalSelection) (*pairing.Channel, hello, error) {
	if (op == "personal") != (selection != nil) {
		return nil, hello{}, errPersonal
	}
	route, path := "", "/link/direct"
	if p.Relay {
		route = p.ID
		if op == "pair" && route == "" {
			route = code
		}
		path = "/link/join"
	}
	ws, err := n.dial(ctx, p.Address, path, route, "", p.LAN)
	if err != nil {
		if p.LAN {
			return nil, hello{}, errors.New("无法连接，请检查私网是否互通，配对码是否有效")
		}
		return nil, hello{}, err
	}
	raw := wrap(ws)
	raw.SetDeadline(time.Now().Add(10 * time.Second))
	stop := context.AfterFunc(ctx, func() { raw.Close() })
	defer stop()
	if selection != nil {
		selection.binding, err = n.personalTarget(raw.Conn, selection.row)
		if err != nil {
			raw.Close()
			return nil, hello{}, err
		}
	}
	ch, err := n.id.Connect(ctx, raw, false, p.ID)
	// Never send a request to this computer's own Hub, even when its
	// public display name differs from the name of the embedded node.
	if err == nil && ch.Peer == n.self {
		err = errors.New("此码属于本机，请输入另一台电脑的配对码")
	}
	if err == nil && selection != nil && n.data.Peers[ch.Peer].ID != "" {
		err = errors.New("这台设备已经配对，请查看已保存的设备")
	}
	if err == nil {
		err = send(ch, hello{Op: op, Name: n.cfg.Name, Code: code})
	}
	var reply hello
	if err == nil {
		reply, err = receive(ch)
	}
	if err != nil && p.Relay && relayInterrupted(err) {
		if op == "pair" {
			err = errors.New("未连上目标 Hub，请核对九位匹配码和中继地址，并确认对方显示「中继在线」")
		} else {
			err = errors.New("未连上目标 Hub，请确认对方显示「中继在线」后重试")
		}
	}
	if err == nil && reply.Error != "" {
		err = errors.New(reply.Error)
		if reply.Error == pairing.ErrRevoked.Error() {
			err = pairing.ErrRevoked
		}
	}
	if err != nil {
		raw.Close()
		return nil, hello{}, err
	}
	raw.SetDeadline(time.Time{})
	return ch, reply, nil
}
func (n *Node) probe(p Peer) error {
	_, _, err := n.probeRoutes(n.ctx, p)
	return err
}
func (n *Node) act(a Action) error {
	n.Lock()
	defer n.Unlock()
	n.prune()
	next := n.data
	next.Peers = maps.Clone(next.Peers)
	switch a.Op {
	case "rescan":
		if n.browser != nil {
			n.browser.cancel()
			n.browser = nil
		}
		fallthrough
	case "browse":
		n.browse()
		return nil
	case "check":
		if n.running != nil && n.running.paths != nil {
			n.running.paths.refresh()
		}
		return nil
	case "nearby":
		return errors.New("请刷新页面，选择 Hub 后输入配对码")
	case "personal":
		if n.browser == nil || len(n.pending) != 0 || a.Device == "" || a.Pin == "" || a.Manage || a.Relay || a.Code != "" || a.Address != "" {
			return errPersonal
		}
		for _, row := range n.browser.list.Live(time.Now()) {
			if row.Path != pairing.Tailscale || row.ID != a.ID || row.Address != a.Target || row.Pin != a.Pin {
				continue
			}
			row.Device = a.Device
			selection := &personalSelection{row: row}
			p := Peer{Address: row.Address, LAN: true, Path: pairing.Tailscale}
			ch, reply, err := n.openChannel(n.ctx, p, "personal", row.ID, selection)
			if err != nil {
				return err
			}
			p.ID, p.Name = ch.Peer, selection.binding.device.Name
			ch.Close()
			if reply.Automatic {
				// A positive reply is only a hint. Revalidate the target and
				// probe the pinned Hub before committing any trust locally.
				if !selection.binding.valid(n.ctx, n.lookup) {
					return errPersonal
				}
				paired, _, err := n.probeRoutes(n.ctx, p)
				if err != nil {
					return err
				}
				next.Peers[p.ID] = paired
				return n.save(next)
			}
			q := n.request(p, "")
			q.Personal, q.binding = p.Name, selection.binding
			n.pending[q.Key] = q
			return nil
		}
		return errPersonal
	case "pair":
		raw := strings.TrimSpace(a.Code)
		code := strings.NewReplacer(" ", "", "-", "").Replace(raw)
		p := Peer{Address: a.Address, Relay: a.Relay}
		if a.ID != "" {
			if n.browser == nil || a.Address != "" || a.Relay {
				return errors.New("工作台已离开，请刷新或输入配对码")
			}
			rows := n.browser.list.Live(time.Now())
			idx := slices.IndexFunc(rows, func(c pairing.Nearby) bool { return c.ID == a.ID && c.Address == a.Target })
			if idx < 0 {
				return errors.New("工作台已离开，请刷新或输入配对码")
			}
			typed, err := rows[idx].DirectCode(raw)
			if err != nil {
				return err
			}
			p = Peer{Address: rows[idx].Address, LAN: true}
			code = typed
		} else if a.Address == "" && !a.Relay && strings.HasPrefix(raw, pairing.RelayPrefix) {
			invite, err := pairing.ParseRelayInvite(raw)
			if err != nil {
				return err
			}
			p.ID, p.Address, p.Relay, code = invite.Node, invite.Relay, true, invite.Code
		} else if a.Address == "" && pairing.IsMatchCode(code) {
			if n.defaultAddress == "" {
				return errors.New("此版本未提供默认中继，请粘贴完整跨网邀请，或展开下方选项填写自建中继地址")
			}
			p.Address, p.Relay = n.defaultAddress, true
		} else if a.Address == "" && !a.Relay {
			ap, suffix, err := pairing.ParseInvite(code)
			if err != nil {
				return err
			}
			code, _ = pairing.Invite(ap, suffix)
			p.LAN = true
			p.Address = "https://" + ap.String()
		} else if len(code) != 9 || !routePattern.MatchString(code) {
			return errors.New("请输入九位匹配码")
		}
		ch, reply, err := n.connect(n.ctx, p, a.Op, code)
		if err != nil {
			return err
		}
		defer ch.Close()
		p.Name, p.ID = reply.Name, ch.Peer
		clear(n.pending)
		n.request(p, ch.Verify)
		return nil
	case "deny":
		delete(n.pending, a.ID)
		return nil
	case "confirm", "confirm-personal":
		q, ok := n.pending[a.ID]
		if !ok {
			return errors.New("配对已过期，请重新发起")
		}
		if q.Personal != "" || a.Op == "confirm-personal" {
			if a.Op != "confirm-personal" || q.Personal == "" || a.Code != "" || a.Manage || !q.binding.valid(n.ctx, n.lookup) {
				return errPersonal
			}
		} else if q.Verify[:6] != a.Code {
			delete(n.pending, a.ID)
			return errors.New("核对数字不一致，已取消配对")
		}
		paired, _, err := n.probeRoutes(n.ctx, q.Peer)
		if q.Personal != "" && errors.Is(err, pairing.ErrRevoked) {
			return errors.New("对方还未允许配对。请在目标电脑确认后重试，已拒绝时请取消并重新申请")
		}
		if err != nil {
			return err
		}
		next.Peers[q.ID] = paired
		if err := n.save(next); err != nil {
			return err
		}
		delete(n.pending, a.ID)
		return nil
	case "forget":
		if a.ID == next.Active || a.ID == "legacy" || a.ID == "local" {
			return errors.New("请先断开连接")
		}
		delete(next.Peers, a.ID)
		return n.save(next)
	case "switch":
		if a.ID == next.Active {
			return nil
		}
		if a.ID == "off" && n.local != nil {
			return errors.New("请选择本机 Hub")
		}
		var candidate *runtime
		if a.ID != "off" {
			p := n.selected(a.ID)
			if p.ID == "" {
				return errors.New("未保存此 Hub")
			}
			if p.ID != "legacy" && p.ID != "local" {
				verified, _, err := n.probeRoutes(n.ctx, p)
				if err != nil {
					return err
				}
				p = verified
				next.Peers[p.ID] = p
			}
			var err error
			candidate, err = n.prepare(p)
			if err != nil {
				return err
			}
		}
		next.Active = a.ID
		commit := func() error { return n.save(next) }
		var err error
		if n.running != nil {
			if n.running.Client == nil && n.running.fleet != nil {
				err = n.localClient.Retire(commit)
			} else if n.running.Client == nil {
				err = n.local.PauseForHubChange(commit)
			} else {
				err = n.running.Retire(commit)
			}
		} else {
			err = commit()
		}
		if err != nil {
			if candidate != nil {
				candidate.dispose()
			}
			return err
		}
		n.stop()
		if candidate != nil {
			return n.start(candidate)
		}
		return nil
	}
	return errors.New("未知操作")
}
func (n *Node) prepare(p Peer) (*runtime, error) {
	if p.ID == "local" && n.local != nil {
		return n.prepareWorker(&runtime{n: n.local}, n.localClient, n.base)
	}
	cfg := n.cfg
	cfg.Workspaces = slices.Clone(cfg.Workspaces)
	// The embedded local path returned above. A different Hub must not
	// inherit access to windows that were visible on this computer only.
	if cfg.Outside.LocalOnly {
		cfg.Outside.Disabled = true
	}
	url, token := n.legacy, n.token
	if p.ID != "legacy" {
		cfg.DataDir = filepath.Join(cfg.DataDir, "hubs", p.ID)
		url, token = p.Address, ""
	}
	local, err := node.New(cfg, nil, n.exe)
	if err != nil {
		return nil, err
	}
	cl, err := node.NewClient(url, token, local, cfg.DataDir)
	if err != nil {
		return nil, err
	}
	rt := &runtime{Client: cl, n: local}
	if p.ID != "legacy" {
		rt.paths = newNodePaths(n, p)
		cl.Tunnel = rt.paths.dial
	}
	return n.prepareWorker(rt, cl, cfg)
}
func (r *runtime) dispose() {
	if r.fleet != nil {
		r.fleet.Close()
	}
	if r.Client != nil {
		r.Close()
	}
}

func (n *Node) prepareWorker(rt *runtime, client *node.Client, cfg node.Config) (*runtime, error) {
	if n.image != nil {
		f, err := client.PrepareFleet(n.image, cfg)
		if err != nil {
			rt.dispose()
			return nil, err
		}
		rt.fleet = f
	}
	return rt, nil
}

func (n *Node) start(rt *runtime) error {
	ctx, cancel := context.WithCancel(n.ctx)
	rt.cancel = cancel
	n.running = rt
	if rt.fleet != nil {
		if err := rt.fleet.Activate(); err != nil {
			n.running = nil
			cancel()
			rt.dispose()
			return err
		}
	} else {
		serve, err := rt.n.ListenHooks(ctx)
		if err != nil {
			n.running = nil
			cancel()
			rt.dispose()
			return err
		}
		rt.wg.Go(func() {
			if err := serve(); err != nil {
				slog.Error("node hook server", "err", err)
				cancel()
			}
		})
	}
	if rt.Client == nil {
		n.local.ResumeLocal()
		n.attach(true)
	} else {
		if rt.paths != nil {
			rt.wg.Go(func() { rt.paths.watch(ctx, rt) })
		}
		rt.wg.Go(func() { rt.Run(ctx) })
	}
	// Register the local link before its first snapshot. Otherwise a fast
	// scan can be discarded and only reappear on the next heartbeat.
	if rt.fleet == nil {
		rt.wg.Go(func() { rt.n.WatchOutside(ctx) })
	}
	return nil
}
func (n *Node) stop() {
	if r := n.running; r != nil {
		if r.Client == nil {
			n.attach(false)
		}
		r.cancel()
		r.wg.Wait()
		r.dispose()
		n.running = nil
	}
}
func (n *Node) Close() {
	n.Lock()
	defer n.Unlock()
	if n.browser != nil {
		n.browser.cancel()
		n.browser = nil
	}
	n.stop()
}

// NewLocalNode runs the local selector in the independent execution process.
// The local client and its outbox stay separate from every paired remote Hub.
// Selecting a different Hub still passes through PauseForHubChange.
func NewLocalNode(ctx context.Context, hubDir string, cfg node.Config, exe string, local *node.Node, client *node.Client, image ...*nodeupdate.Image) (*Node, error) {
	h, err := open(hubDir, "hub")
	if err != nil {
		return nil, err
	}
	var cancel context.CancelFunc
	var wg sync.WaitGroup
	return newNode(ctx, cfg, exe, "", "", local, func(active bool) {
		if !active {
			cancel()
			wg.Wait()
			return
		}
		var linkCtx context.Context
		linkCtx, cancel = context.WithCancel(ctx)
		wg.Go(func() { _ = client.Run(linkCtx) })
	}, h.id.ID, client, image...)
}

func (n *Node) LocalActive() bool {
	n.Lock()
	defer n.Unlock()
	return n.local != nil && n.data.Active == "local"
}

// ReserveLocal keeps the existing pairing panel and rejects duplicate names
// even during a reconnect or while the executor is attached to another Hub.
func (h *Hub) ReserveLocal(name string) {
	h.Lock()
	defer h.Unlock()
	h.embedded, h.localName = true, name
}
