package pairlink

import (
	"context"
	"encoding/binary"
	"encoding/json"
	"errors"
	"io"
	"maps"
	"net"
	"net/http"
	"strings"
	"time"

	"github.com/gorilla/websocket"
	"github.com/yintamaa/life-agent/pkg/pairing"
)

const lanTransport = "lan"
const tailTransport = "tailscale"

func nodePath(addr string) pairing.Path {
	switch addr {
	case lanTransport:
		return pairing.LAN
	case "", tailTransport:
		return pairing.Tailscale
	default:
		return pairing.Relay
	}
}

type NodeHandler func(string, http.ResponseWriter, *http.Request)
type Hub struct {
	lan       localNetwork
	embedded  bool
	localName string
	*state
	ctx      context.Context
	name     string
	serve    NodeHandler
	sessions map[*stream]Peer
	reset    context.CancelFunc
	ready    map[string]bool
	problems map[string]string
	slots    chan struct{}
	last     time.Time
}

func NewHub(ctx context.Context, dir, name string, serve NodeHandler) (*Hub, error) {
	s, err := open(dir, "hub")
	if err != nil {
		return nil, err
	}
	h := &Hub{state: s, ctx: ctx, name: name, serve: serve, sessions: map[*stream]Peer{}, slots: make(chan struct{}, 64)}
	h.Lock()
	h.restart()
	h.Unlock()
	return h, nil
}
func (h *Hub) Panel() http.HandlerFunc { return management(h, true) }
func (h *Hub) view() View {
	h.Lock()
	defer h.Unlock()
	h.prune()
	v := View{Role: "hub", Network: h.networkView(), Embedded: h.embedded, Name: h.name,
		ShortID: h.id.ID[:10], Code: h.data.Code, Address: h.data.Address, Status: h.relayStatus()}
	v.Auto = h.data.Auto
	v.Checks = h.hubChecks(v.Status)
	for _, p := range h.data.Peers {
		p.Path = "" // the pairing transport may no longer be in use
		for _, id := range h.sessions {
			if p.ID == id.ID {
				p.Online = true
				p.Path = id.Path
			}
		}
		if p.Mobile {
			last := h.lan.lastUse[p.ID]
			p.Online = len(h.lan.requests[p.ID]) > 0 || time.Since(last.seen) < 55*time.Second
			if last.path != "" {
				p.Path = last.path
			}
		}
		v.Peers = append(v.Peers, p)
	}
	for _, q := range h.pending {
		if !q.Mobile {
			q.Verify = q.Verify[:6]
		} else {
			q.Verify = ""
		}
		v.Requests = append(v.Requests, q)
	}
	return v
}
func (h *Hub) act(a Action) error {
	h.Lock()
	defer h.Unlock()
	h.prune()
	next := h.data
	next.Peers = maps.Clone(next.Peers)
	switch a.Op {
	case "invite":
		return h.invite(a.Address, !a.Single)
	case "paths":
		if len(h.data.Peers) == 0 && h.lan.code == "" {
			return errors.New("请先生成配对码")
		}
		if h.lan.code != "" {
			return errors.New("请先完成或取消当前配对")
		}
		return h.listen(a.Address, !a.Single)
	case "check":
		h.checkSoon()
		return nil
	case "cancel-invite":
		h.endInvite()
		return nil
	case "relay":
		if a.Address != "" {
			if _, err := pairing.Endpoint(a.Address); err != nil {
				return err
			}
			if !strings.HasPrefix(a.Address, "http://") && !(pairing.Routes{Relay: a.Address}).Valid() {
				return errors.New("请填写有效的中继 HTTPS 根地址")
			}
			if a.Secret == "" {
				return errors.New("请输入中继注册密钥")
			}
		}
		if a.Address != "" && h.lan.app != nil {
			if a.EnablePaths {
				next.Auto = true
			}
			if err := h.ensureKey(); err != nil {
				return err
			}
			next.LANKey = h.data.LANKey
		}
		next.Address, next.Secret = a.Address, a.Secret
	case "rotate":
		next.Code = pairing.Code()
	case "deny":
		delete(h.pending, a.ID)
		return nil
	case "approve":
		q, ok := h.pending[a.ID]
		if !ok {
			return errors.New("请求已过期")
		}
		if q.LAN && !time.Now().Before(h.lan.until) {
			delete(h.pending, a.ID)
			return errors.New("配对码已过期，请重新生成")
		}
		expected := q.Verify
		if !q.Mobile {
			expected = q.Verify[6:]
		}
		if a.Code != expected {
			delete(h.pending, a.ID)
			return errors.New("核对数字不一致，已拒绝")
		}
		for id, p := range next.Peers {
			if !q.Mobile && !p.Mobile && id != q.ID && p.Name == q.Name {
				return errors.New("已存在同名节点，请先核实并撤销旧授权")
			}
		}
		q.Manage = q.Mobile && a.Manage
		next.Peers[q.ID] = q.Peer
	case "manage":
		p, ok := next.Peers[a.ID]
		if !ok || !p.Mobile {
			return errors.New("未找到此手机的配对记录")
		}
		p.Manage = a.Manage
		next.Peers[a.ID] = p
	case "revoke":
		delete(next.Peers, a.ID)
	default:
		return errors.New("无效操作")
	}
	if err := h.save(next); err != nil {
		return err
	}
	switch a.Op {
	case "relay", "rotate":
		if a.Op == "relay" {
			for c := range h.lan.relayed {
				delete(h.lan.relayed, c)
				c.Close()
			}
			h.lan.checks = nil
			h.updateQR()
			for c, p := range h.sessions {
				if p.Relay {
					c.Close()
				}
			}
		}
		clear(h.pending)
		h.restart()
		h.checkSoon()
	case "approve":
		if h.pending[a.ID].LAN {
			h.endInvite()
		}
		delete(h.pending, a.ID)
		h.checkSoon()
	case "manage":
		h.disconnectPhone(a.ID)
	case "revoke":
		h.disconnectPhone(a.ID)
		delete(h.lan.lastUse, a.ID)
		if !h.hasLANPeer() && h.lan.code == "" {
			h.closeNetwork()
		}
		for k, q := range h.pending {
			if q.ID == a.ID {
				delete(h.pending, k)
			}
		}
		for c, id := range h.sessions {
			if id.ID == a.ID {
				c.Close()
			}
		}
	}
	return nil
}
func (h *Hub) restart() {
	if h.reset != nil {
		h.reset()
	}
	ctx, cancel := context.WithCancel(h.ctx)
	h.reset = cancel
	h.ready = map[string]bool{}
	h.problems = map[string]string{}
	if h.data.Address != "" {
		for _, route := range []string{h.data.Code, h.id.ID} {
			go h.wait(ctx, h.data.Address, h.data.Secret, route, false)
		}
		if h.lan.app != nil && h.lan.pin != "" {
			for _, route := range []string{h.lan.pin, pairing.PhoneRoute(h.data.Code)} {
				go h.wait(ctx, h.data.Address, h.data.Secret, route, true)
			}
		}
	}
}
func (h *Hub) wait(ctx context.Context, addr, secret, key string, phone bool) {
	first := true
	for ctx.Err() == nil {
		c, err := dial(ctx, addr, "/link/wait", key, secret)
		if err == nil {
			stop := context.AfterFunc(ctx, func() { c.Close() })
			c.SetReadDeadline(time.Now().Add(50 * time.Second))
			ping := c.PingHandler()
			c.SetPingHandler(func(s string) error {
				c.SetReadDeadline(time.Now().Add(50 * time.Second))
				return ping(s)
			})
			_, b, e := c.ReadMessage()
			if e == nil && string(b) == "ready" {
				h.Lock()
				if ctx.Err() == nil {
					h.ready[key] = true
					if phone && key == h.lan.pin && (first || h.problems[key] != "") {
						h.checkSoon()
					}
					first = false
					delete(h.problems, key)
				}
				h.Unlock()
				_, b, e = c.ReadMessage()
				h.Lock()
				if ctx.Err() == nil {
					h.ready[key] = false
				}
				h.Unlock()
				if stop() && e == nil && string(b) == "start" {
					// Rotating the discovery code does not disconnect paired nodes.
					c.SetPingHandler(nil)
					if phone {
						go h.acceptPhone(c, addr)
					} else {
						go h.accept(c, addr)
					}
					continue
				}
			}
			stop()
			c.Close()
		}
		h.Lock()
		if ctx.Err() == nil {
			h.problems[key] = "中继连接已断开，正在重试"
			if err != nil {
				h.problems[key] = err.Error()
			}
		}
		h.Unlock()
		select {
		case <-ctx.Done():
			return
		case <-time.After(time.Second):
		}
	}
}

// Direct handles only the encrypted pairing protocol. No general API is
// reachable on this transport.
func (h *Hub) Direct(w http.ResponseWriter, r *http.Request) {
	c, err := upgrade.Upgrade(w, r, nil)
	if err == nil {
		h.accept(c, "")
	}
}

type hello struct {
	Op, Code, Name, Error string
	Routes                *pairing.Routes `json:",omitempty"`
}

func send(w io.Writer, v hello) error {
	b, err := json.Marshal(v)
	if err != nil {
		return err
	}
	if len(b) > 2048 {
		return errors.New("message too long")
	}
	if err = binary.Write(w, binary.BigEndian, uint16(len(b))); err != nil {
		return err
	}
	_, err = w.Write(b)
	return err
}
func receive(r io.Reader) (hello, error) {
	var v hello
	var n uint16
	if err := binary.Read(r, binary.BigEndian, &n); err != nil {
		return v, err
	}
	if n > 2048 {
		return v, errors.New("message too long")
	}
	b := make([]byte, n)
	if _, err := io.ReadFull(r, b); err != nil {
		return v, err
	}
	err := json.Unmarshal(b, &v)
	return v, err
}
func (h *Hub) authorize(c *stream, ch *pairing.Channel, v hello, addr string) error {
	h.Lock()
	defer h.Unlock()
	path := nodePath(addr)
	if path == pairing.Relay && addr != h.data.Address {
		return errors.New("中继已停用")
	}
	if v.Op == "pair" {
		h.prune()
		if time.Since(h.last) < time.Second || len(h.pending) >= 10 {
			return errors.New("请求频繁，请稍后重试")
		}
		h.last = time.Now()
		lan := addr == lanTransport || addr == tailTransport
		if v.Name == h.localName && h.localName != "" {
			return errors.New("节点与本机同名，请在另一台电脑设置不同的节点名")
		}
		if (lan && !h.validInvite(v.Code)) || (!lan && v.Code != h.data.Code) || v.Name == "" || len(v.Name) > 100 || strings.TrimSpace(v.Name) != v.Name {
			return errors.New("匹配码或节点名无效")
		}
		h.request(Peer{ID: ch.Peer, Name: v.Name, Relay: path == pairing.Relay, LAN: lan, Path: path}, ch.Verify)
		return nil
	}
	p, ok := h.data.Peers[ch.Peer]
	if !ok || p.Mobile || p.Name != v.Name {
		return pairing.ErrRevoked
	}
	if v.Op == "link" {
		h.sessions[c] = Peer{ID: ch.Peer, Relay: path == pairing.Relay, LAN: addr == lanTransport || addr == tailTransport, Path: path}
		return nil
	}
	if v.Op == "probe" {
		return nil
	}
	return errors.New("无效请求")
}
func (h *Hub) accept(ws *websocket.Conn, addr string) {
	defer ws.Close()
	select {
	case h.slots <- struct{}{}:
		defer func() { <-h.slots }()
	default:
		return
	}
	c := wrap(ws)
	stop := context.AfterFunc(h.ctx, func() { c.Close() })
	defer stop()
	c.SetDeadline(time.Now().Add(12 * time.Second))
	ch, err := h.id.Connect(h.ctx, c, true, "")
	if err != nil {
		return
	}
	v, err := receive(ch)
	if err != nil {
		return
	}
	if err = h.authorize(c, ch, v, addr); err != nil {
		send(ch, hello{Error: err.Error()})
		return
	}
	defer func() { h.Lock(); delete(h.sessions, c); h.Unlock() }()
	reply := hello{Name: h.name}
	if v.Op == "probe" || v.Op == "link" {
		h.Lock()
		routes := h.routes()
		h.Unlock()
		reply.Routes = &routes
	}
	if send(ch, reply) != nil || v.Op != "link" {
		return
	}
	c.SetDeadline(time.Time{})
	// Serve only one authenticated upgrade. The outer socket is owned here
	// until ServeNode returns, including after HTTP hijack.
	done := make(chan struct{})
	srv := http.Server{ReadHeaderTimeout: 10 * time.Second, MaxHeaderBytes: 8192, Handler: http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		defer close(done)
		if r.Method == "GET" && r.URL.Path == "/api/node" {
			h.serve(v.Name, w, r)
		}
	})}
	srv.SetKeepAlivesEnabled(false)
	srv.ConnState = func(_ net.Conn, s http.ConnState) {
		if s == http.StateClosed {
			select {
			case <-done:
			default:
				close(done)
			}
		}
	}
	// net/http interrupts a background read during Hijack by expiring the
	// connection deadline. Isolate that timeout from the outer WebSocket,
	// whose reader cannot be reused after a timeout.
	a, b := net.Pipe()
	defer a.Close()
	defer b.Close()
	go func() { io.Copy(b, ch); b.Close() }()
	go func() { io.Copy(ch, b); c.Close() }()
	srv.Serve(&onceListener{Conn: a})
	<-done
}

type onceListener struct {
	net.Conn
	used bool
}

func (l *onceListener) Accept() (net.Conn, error) {
	if l.used {
		return nil, net.ErrClosed
	}
	l.used = true
	return l.Conn, nil
}
func (l *onceListener) Close() error   { return nil }
func (l *onceListener) Addr() net.Addr { return l.LocalAddr() }
