// Package pairlink adapts pairing to the existing node WebSocket protocol.
package pairlink

import (
	"context"
	"crypto/subtle"
	"crypto/tls"
	"errors"
	"io"
	"net"
	"net/http"
	"regexp"
	"sync"
	"time"

	"github.com/gorilla/websocket"
	"github.com/yintamaa/life-agent/pkg/pairing"
)

var upgrade = websocket.Upgrader{CheckOrigin: func(r *http.Request) bool { return r.Header.Get("Origin") == "" }}
var routePattern = regexp.MustCompile("^(?:[0-9]{9}|[0-9a-f]{64})$")

const frameLimit = 65536

// Relay matches a waiting Hub socket with one dialing node. Only a relay
// operator can register routes. No HTTP or TCP destination is supplied by peers.
func Relay(secret string) http.Handler {
	return newRelay(secret, nil)
}

func newRelay(secret string, managed *managedLimits) http.Handler {
	var mu sync.Mutex
	type slot struct {
		socket  *websocket.Conn
		joined  chan *websocket.Conn
		started chan struct{}
	}
	waiting := map[string]*slot{}
	slots := make(chan struct{}, 256)
	mux := http.NewServeMux()
	mux.HandleFunc("GET /link/{role}", func(w http.ResponseWriter, r *http.Request) {
		key := r.Header.Get("X-Pair-Route")
		role := r.PathValue("role")
		if !routePattern.MatchString(key) || (role != "join" && role != "wait") {
			http.Error(w, "invalid route", 400)
			return
		}
		if role == "wait" && managed == nil && (secret == "" || subtle.ConstantTimeCompare([]byte(r.Header.Get("Authorization")), []byte("Bearer "+secret)) != 1) {
			http.Error(w, "denied", 403)
			return
		}
		if managed != nil {
			if r.Header.Get("Authorization") != "" || r.Header.Get("Cookie") != "" || r.URL.RawQuery != "" {
				http.Error(w, "unexpected credentials", http.StatusForbidden)
				return
			}
			release := managed.acquire(r, time.Now())
			if release == nil {
				http.Error(w, "busy", http.StatusTooManyRequests)
				return
			}
			defer release()
		}
		select {
		case slots <- struct{}{}:
			defer func() { <-slots }()
		default:
			http.Error(w, "busy", 503)
			return
		}
		c, err := upgrade.Upgrade(w, r, nil)
		if err != nil {
			return
		}
		defer c.Close()
		c.SetReadLimit(frameLimit)
		if role == "wait" {
			if managed != nil && !managed.register(c, key) {
				return
			}
			entry := &slot{c, make(chan *websocket.Conn, 1), make(chan struct{}, 1)}
			defer close(entry.started)
			mu.Lock()
			if waiting[key] != nil {
				mu.Unlock()
				return
			}
			waiting[key] = entry
			mu.Unlock()
			defer func() {
				mu.Lock()
				if waiting[key] == entry {
					delete(waiting, key)
				}
				mu.Unlock()
			}()
			c.SetWriteDeadline(time.Now().Add(5 * time.Second))
			if c.WriteMessage(websocket.TextMessage, []byte("ready")) != nil {
				return
			}
			// Watch the waiting socket for disconnects, even before a node arrives.
			c.SetReadDeadline(time.Now().Add(65 * time.Second))
			c.SetPongHandler(func(string) error { return c.SetReadDeadline(time.Now().Add(65 * time.Second)) })
			first := make(chan []byte, 1)
			go func() {
				typ, data, err := c.ReadMessage()
				if err != nil || typ != websocket.BinaryMessage {
					data = nil
				}
				first <- data
			}()
			tick := time.NewTicker(20 * time.Second)
			defer tick.Stop()
			for {
				select {
				case <-tick.C:
					if c.WriteControl(websocket.PingMessage, nil, time.Now().Add(5*time.Second)) != nil {
						return
					}
				case <-first:
					return
				case node := <-entry.joined:
					defer node.Close()
					c.SetWriteDeadline(time.Now().Add(5 * time.Second))
					if c.WriteMessage(websocket.TextMessage, []byte("start")) != nil {
						return
					}
					entry.started <- struct{}{}
					data := <-first
					if data == nil {
						return
					}
					node.SetWriteDeadline(time.Now().Add(10 * time.Second))
					if node.WriteMessage(websocket.BinaryMessage, data) != nil {
						return
					}
					forward(c, node)
					return
				}
			}
		}
		// A probe and link often arrive one RTT apart. Allow the Hub time
		// to replenish the waiting route without retrying the user action.
		var peer *slot
		for i := 0; i < 20; i++ {
			mu.Lock()
			peer = waiting[key]
			delete(waiting, key)
			mu.Unlock()
			if peer != nil {
				break
			}
			time.Sleep(50 * time.Millisecond)
		}
		if peer == nil {
			return
		}
		defer peer.socket.Close()
		peer.joined <- c
		if _, ok := <-peer.started; !ok {
			return
		}
		forward(c, peer.socket)
	})
	return mux
}

func forward(from, to *websocket.Conn) {
	// An event stream can be silent indefinitely in one direction. Probe
	// the outer socket independently without inserting bytes into TLS.
	done := make(chan struct{})
	defer close(done)
	from.SetPongHandler(func(string) error {
		return from.SetReadDeadline(time.Now().Add(90 * time.Second))
	})
	go func() {
		tick := time.NewTicker(25 * time.Second)
		defer tick.Stop()
		for {
			select {
			case <-done:
				return
			case <-tick.C:
				if from.WriteControl(websocket.PingMessage, nil, time.Now().Add(5*time.Second)) != nil {
					from.Close()
					return
				}
			}
		}
	}()
	for {
		from.SetReadDeadline(time.Now().Add(90 * time.Second))
		typ, b, err := from.ReadMessage()
		if err != nil || typ != websocket.BinaryMessage {
			return
		}
		to.SetWriteDeadline(time.Now().Add(10 * time.Second))
		if to.WriteMessage(typ, b) != nil {
			return
		}
	}
}

// stream carries one TLS record stream over binary messages. Each writer is
// serialized by tls.Conn. Limit individual records before allocating buffers.
type stream struct {
	net.Conn
	ws       *websocket.Conn
	reader   io.Reader
	mu       sync.Mutex
	deadline time.Time
}

func wrap(c *websocket.Conn) *stream {
	c.SetReadLimit(frameLimit)
	return &stream{Conn: c.NetConn(), ws: c}
}
func (s *stream) Read(p []byte) (int, error) {
	for {
		if s.reader == nil {
			typ, r, err := s.ws.NextReader()
			if err != nil {
				return 0, err
			}
			if typ != websocket.BinaryMessage {
				return 0, errors.New("expected binary data")
			}
			s.reader = r
		}
		n, err := s.reader.Read(p)
		if err != io.EOF {
			return n, err
		}
		s.reader = nil
		if n > 0 {
			return n, nil
		}
	}
}
func (s *stream) SetWriteDeadline(t time.Time) error {
	s.mu.Lock()
	s.deadline = t
	s.mu.Unlock()
	return s.Conn.SetWriteDeadline(t)
}
func (s *stream) SetDeadline(t time.Time) error {
	if err := s.SetWriteDeadline(t); err != nil {
		return err
	}
	return s.SetReadDeadline(t)
}
func (s *stream) Write(p []byte) (int, error) {
	s.mu.Lock()
	d := s.deadline
	s.mu.Unlock()
	s.ws.SetWriteDeadline(d)
	if err := s.ws.WriteMessage(websocket.BinaryMessage, p); err != nil {
		return 0, err
	}
	return len(p), nil
}

func dial(ctx context.Context, address, path, key, secret string) (*websocket.Conn, error) {
	return dialTransport(ctx, address, path, key, secret, false)
}

func dialTransport(ctx context.Context, address, path, key, secret string, lan bool) (*websocket.Conn, error) {
	base, err := pairing.Endpoint(address)
	if err != nil {
		return nil, err
	}
	h := http.Header{}
	if key != "" {
		h.Set("X-Pair-Route", key)
	}
	if secret != "" {
		h.Set("Authorization", "Bearer "+secret)
	}
	d := websocket.Dialer{HandshakeTimeout: 8 * time.Second, Proxy: http.ProxyFromEnvironment}
	if lan {
		// LAN's outer WebSocket is only a transport. No credentials, names
		// or RPCs are sent outside the inner mutually authenticated TLS 1.3
		// channel with its own pairing comparison and permanent Hub pin.
		if path != "/link/direct" || key != "" || secret != "" {
			return nil, errors.New("invalid private link")
		}
		d.Proxy = nil
		d.TLSClientConfig = &tls.Config{MinVersion: tls.VersionTLS12, InsecureSkipVerify: true}
	}
	c, resp, err := d.DialContext(ctx, base+path, h)
	if err != nil && (path == "/link/wait" || path == "/link/join") {
		// Only send fixed, actionable diagnostics to the local UI. Avoid
		// echoing response bodies, proxy URLs or credentials.
		register := path == "/link/wait"
		var certErr *tls.CertificateVerificationError
		var dnsErr *net.DNSError
		switch {
		case resp != nil && resp.StatusCode == http.StatusTooManyRequests:
			return nil, errors.New("中继当前连接较多，请稍后重试")
		case register && secret == "" && resp != nil && (resp.StatusCode == http.StatusUnauthorized || resp.StatusCode == http.StatusForbidden):
			return nil, errors.New("默认中继暂不接受登记，请稍后重试或改用直连")
		case resp != nil && (resp.StatusCode == http.StatusUnauthorized || resp.StatusCode == http.StatusForbidden):
			if !register {
				return nil, errors.New("中继拒绝连接，请检查中继地址和代理访问权限")
			}
			return nil, errors.New("中继拒绝注册，请核对注册密钥和代理访问权限")
		case resp != nil && resp.StatusCode == http.StatusServiceUnavailable:
			if !register {
				return nil, errors.New("中继暂时不可用，请稍后重试")
			}
			return nil, errors.New("中继暂时不可用，正在重试")
		case resp != nil:
			return nil, errors.New("中继握手失败，请检查地址和反向代理的 WebSocket 配置")
		case errors.As(err, &certErr):
			return nil, errors.New("无法验证中继证书，请检查域名和 HTTPS 证书")
		case errors.As(err, &dnsErr):
			return nil, errors.New("无法解析中继域名，请检查域名和 DNS 设置")
		case !register:
			return nil, errors.New("无法连接中继，请检查网络和中继地址后重试")
		default:
			return nil, errors.New("无法连接中继，请检查网络和服务状态，正在重试")
		}
	}
	if err == nil {
		c.SetReadLimit(frameLimit)
	}
	return c, err
}

// A missing route closes the upgraded socket before the Hub can answer.
// Keep identity checks and explicit authorization errors distinct.
func relayInterrupted(err error) bool {
	var closed *websocket.CloseError
	var network net.Error
	return errors.As(err, &closed) || errors.As(err, &network) ||
		errors.Is(err, io.EOF) || errors.Is(err, io.ErrUnexpectedEOF) || errors.Is(err, net.ErrClosed)
}
