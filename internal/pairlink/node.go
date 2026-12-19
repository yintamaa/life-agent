package pairlink

import (
	"context"
	"errors"
	"log/slog"
	"maps"
	"net"
	"net/http"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/yintamaa/life-agent/internal/node"
	"github.com/yintamaa/life-agent/pkg/pairing"
)

type Node struct {
	*state
	ctx                context.Context
	cfg                node.Config
	exe, legacy, token string
	running            *runtime
}
type runtime struct {
	*node.Client
	n      *node.Node
	cancel context.CancelFunc
	wg     sync.WaitGroup
}

func NewNode(ctx context.Context, cfg node.Config, exe, url, token string) (*Node, error) {
	s, err := open(cfg.DataDir, "node")
	if err != nil {
		return nil, err
	}
	cfg.Workspaces = slices.Clone(cfg.Workspaces)
	sample, err := node.New(cfg, nil, exe)
	if err != nil {
		return nil, err
	}
	cfg.Name = sample.Name()
	n := &Node{state: s, ctx: ctx, cfg: cfg, exe: exe, legacy: url, token: token}
	if n.data.Active == "" && url != "" {
		n.data.Active = "legacy"
	}
	p := n.selected(n.data.Active)
	if p.ID != "" {
		rt, err := n.prepare(p)
		if err != nil {
			return nil, err
		}
		n.start(rt)
	}
	return n, nil
}
func (n *Node) Panel() http.HandlerFunc { return management(n) }
func (n *Node) selected(id string) Peer {
	if id == "legacy" && n.legacy != "" {
		return Peer{ID: id, Name: "原配置 · " + n.legacy}
	}
	return n.data.Peers[id]
}
func (n *Node) view() View {
	n.Lock()
	defer n.Unlock()
	n.prune()
	v := View{Role: "node", Name: n.cfg.Name, Active: n.data.Active, Status: "未连接"}
	if n.running != nil {
		v.Status = "连接中，离线时自动重试"
		if n.running.Online() {
			v.Status = "已连接"
		}
	}
	if n.legacy != "" {
		v.Peers = append(v.Peers, n.selected("legacy"))
	}
	for _, p := range n.data.Peers {
		v.Peers = append(v.Peers, p)
	}
	for _, q := range n.pending {
		q.Verify = q.Verify[6:]
		v.Requests = append(v.Requests, q)
	}
	return v
}
func (n *Node) connect(ctx context.Context, p Peer, op, code string) (*pairing.Channel, string, error) {
	route, path := "", "/link/direct"
	if p.Relay {
		route = p.ID
		if op == "pair" {
			route = code
		}
		path = "/link/join"
	}
	ws, err := dial(ctx, p.Address, path, route, "")
	if err != nil {
		return nil, "", err
	}
	raw := wrap(ws)
	raw.SetDeadline(time.Now().Add(10 * time.Second))
	stop := context.AfterFunc(ctx, func() { raw.Close() })
	defer stop()
	ch, err := n.id.Connect(ctx, raw, false, p.ID)
	if err == nil {
		err = send(ch, hello{Op: op, Name: n.cfg.Name, Code: code})
	}
	var reply hello
	if err == nil {
		reply, err = receive(ch)
	}
	if err == nil && reply.Error != "" {
		err = errors.New(reply.Error)
	}
	if err != nil {
		raw.Close()
		return nil, "", err
	}
	raw.SetDeadline(time.Time{})
	return ch, reply.Name, nil
}
func (n *Node) probe(p Peer) error {
	ch, _, err := n.connect(n.ctx, p, "probe", "")
	if err == nil {
		ch.Close()
	}
	return err
}
func (n *Node) act(a Action) error {
	n.Lock()
	defer n.Unlock()
	n.prune()
	next := n.data
	next.Peers = maps.Clone(next.Peers)
	switch a.Op {
	case "pair":
		code := strings.ReplaceAll(a.Code, " ", "")
		if len(code) != 9 || !routePattern.MatchString(code) {
			return errors.New("请输入九位匹配码")
		}
		p := Peer{Address: a.Address, Relay: a.Relay}
		ch, name, err := n.connect(n.ctx, p, "pair", code)
		if err != nil {
			return err
		}
		defer ch.Close()
		p.Name, p.ID = name, ch.Peer
		clear(n.pending)
		n.request(p, ch.Verify)
		return nil
	case "deny":
		delete(n.pending, a.ID)
		return nil
	case "confirm":
		q, ok := n.pending[a.ID]
		if !ok {
			return errors.New("配对已过期，请重新发起")
		}
		if q.Verify[:6] != a.Code {
			delete(n.pending, a.ID)
			return errors.New("核对数字不一致，已取消配对")
		}
		if err := n.probe(q.Peer); err != nil {
			return err
		}
		next.Peers[q.ID] = q.Peer
		if err := n.save(next); err != nil {
			return err
		}
		delete(n.pending, a.ID)
		return nil
	case "forget":
		if a.ID == next.Active || a.ID == "legacy" {
			return errors.New("请先断开连接")
		}
		delete(next.Peers, a.ID)
		return n.save(next)
	case "switch":
		if a.ID == next.Active {
			return nil
		}
		var candidate *runtime
		if a.ID != "off" {
			p := n.selected(a.ID)
			if p.ID == "" {
				return errors.New("未保存此 Hub")
			}
			if p.ID != "legacy" {
				if err := n.probe(p); err != nil {
					return err
				}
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
			err = n.running.Retire(commit)
		} else {
			err = commit()
		}
		if err != nil {
			if candidate != nil {
				candidate.Close()
			}
			return err
		}
		n.stop()
		if candidate != nil {
			n.start(candidate)
		}
		return nil
	}
	return errors.New("未知操作")
}
func (n *Node) prepare(p Peer) (*runtime, error) {
	cfg := n.cfg
	cfg.Workspaces = slices.Clone(cfg.Workspaces)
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
	if p.ID != "legacy" {
		cl.Tunnel = func(ctx context.Context) (net.Conn, error) {
			ch, _, err := n.connect(ctx, p, "link", "")
			if err != nil {
				return nil, err
			}
			return ch, nil
		}
	}
	return &runtime{Client: cl, n: local}, nil
}
func (n *Node) start(rt *runtime) {
	ctx, cancel := context.WithCancel(n.ctx)
	rt.cancel = cancel
	n.running = rt
	rt.wg.Go(func() {
		if err := rt.n.Serve(ctx); err != nil {
			slog.Error("node hook server", "err", err)
			cancel()
		}
	})
	rt.wg.Go(func() { rt.n.WatchOutside(ctx) })
	rt.wg.Go(func() { rt.Run(ctx) })
}
func (n *Node) stop() {
	if r := n.running; r != nil {
		r.cancel()
		r.wg.Wait()
		r.Close()
		n.running = nil
	}
}
func (n *Node) Close() { n.Lock(); defer n.Unlock(); n.stop() }
