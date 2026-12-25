package node

import (
	"context"
	"crypto/rand"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"github.com/gorilla/websocket"
	_ "modernc.org/sqlite"

	"github.com/yintamaa/life-agent/pkg/agent"
	"github.com/yintamaa/life-agent/pkg/localpath"
)

// Node link protocol (JSON text frames over one WebSocket, node dials hub):
//
//	node → hub  {"type":"hello","node":"name","info":{...}}
//	hub  → node {"type":"welcome","acked":N}         // last event seq the hub has persisted
//	node → hub  {"type":"event","seq":N,"kind":"session_event"|"approval_request",...}
//	hub  → node {"type":"ack","seq":N}               // persisted; node drops ≤ N from its outbox
//	node → hub  {"type":"synced","active":[…]}      // fresh inventory after replay, once per connection
//	hub  → node {"type":"req","id":"…","method":"run_turn"|"cancel"|"decide","params":{…}}
//	node → hub  {"type":"res","id":"…","ok":true,"error":"","result":…}
//	node → hub  {"type":"outside","outside":[…]}     // snapshot of outside sessions (outside.go)
//
// Events go through a durable SQLite outbox, so nothing a node reports is
// lost across disconnects or restarts of either side (at-least-once; the hub
// dedupes by seq). Requests are not queued: if the link is down the hub
// reports the node offline. Outside-session snapshots are not queued either:
// only the latest matters, and it is sent again on every reconnect.
type Frame struct {
	ReadOnly bool             `json:"read_only,omitempty"`
	Recovery bool             `json:"recovery,omitempty"`
	Active   []string         `json:"active,omitempty"`
	OutboxID string           `json:"outbox_id,omitempty"`
	Type     string           `json:"type"`
	Node     string           `json:"node,omitempty"`
	Info     *Info            `json:"info,omitempty"`
	Acked    int64            `json:"acked,omitempty"`
	Seq      int64            `json:"seq,omitempty"`
	Kind     string           `json:"kind,omitempty"`
	TaskID   string           `json:"task_id,omitempty"`
	Event    *agent.Event     `json:"event,omitempty"`
	Approval *ApprovalReq     `json:"approval,omitempty"`
	ID       string           `json:"id,omitempty"`
	Method   string           `json:"method,omitempty"`
	Params   json.RawMessage  `json:"params,omitempty"`
	OK       bool             `json:"ok,omitempty"`
	Error    string           `json:"error,omitempty"`
	Result   json.RawMessage  `json:"result,omitempty"`
	Outside  []OutsideSession `json:"outside,omitempty"`

	// Only the private local hello can carry readings across a Hub restart.
	LocalQuotas []agent.QuotaReading `json:"local_quotas,omitempty"`
}

// DecideParams is the payload of the "decide" request.
type DecideParams struct {
	ID     string `json:"id"`
	Allow  bool   `json:"allow"`
	Reason string `json:"reason"`
}

// CancelParams is the payload of the "cancel" request.
type CancelParams struct {
	TaskID string `json:"task_id"`
}

// Client connects a Node to a remote hub. It implements Hub for the node.
type Client struct {
	// The persistent link owns one outbox. An executor only has a return pipe.
	fleet  *Fleet
	parent *returnPipe
	local  bool
	// Tunnel is set before Run for paired links. The returned connection is
	// already encrypted and peer-authenticated. Never send a legacy token on it.
	Tunnel    func(context.Context) (net.Conn, error)
	gate      sync.RWMutex
	retired   bool
	projectMu sync.Mutex // order changes and the snapshots they publish, even across reconnects

	hubURL, token string
	outboxID      string
	node          *Node
	db            *sql.DB
	kick          chan struct{}
	reconnect     chan struct{}

	mu           sync.Mutex
	conn         *wsConn          // the live link, nil while down
	outside      []OutsideSession // latest snapshot, resent on reconnect
	hasOut       bool
	infoRevision uint64

	quotas          map[string]localQuota
	quotaGeneration uint64
}

// NewClient opens the outbox under dataDir and wires itself as the node's hub.
func NewClient(hubURL, token string, n *Node, dataDir string) (*Client, error) {
	if err := os.MkdirAll(dataDir, 0o700); err != nil {
		return nil, err
	}
	db, err := sql.Open("sqlite", localpath.URI(filepath.Join(dataDir, "outbox.db"), "_pragma=journal_mode(WAL)&_pragma=busy_timeout(5000)"))
	if err != nil {
		return nil, err
	}
	if _, err := db.Exec(`CREATE TABLE IF NOT EXISTS outbox (seq INTEGER PRIMARY KEY AUTOINCREMENT, frame TEXT NOT NULL)`); err != nil {
		db.Close()
		return nil, err
	}
	// A replacement outbox may start at sequence 1 under an existing node
	// name. Keep its cursor separate. Preserve the legacy cursor for a DB
	// that already produced events before this protocol version.
	if _, err := db.Exec(`CREATE TABLE IF NOT EXISTS identity (id INTEGER PRIMARY KEY, stream TEXT NOT NULL)`); err != nil {
		db.Close()
		return nil, err
	}
	if _, err := db.Exec(`INSERT OR IGNORE INTO identity VALUES(1,CASE WHEN EXISTS(SELECT 1 FROM sqlite_sequence WHERE name='outbox') THEN '' ELSE ? END)`, rand.Text()); err != nil {
		db.Close()
		return nil, err
	}
	var stream string
	if err := db.QueryRow(`SELECT stream FROM identity WHERE id=1`).Scan(&stream); err != nil {
		db.Close()
		return nil, err
	}
	c := &Client{outboxID: stream, hubURL: wsURL(hubURL), token: token, node: n, db: db, kick: make(chan struct{}, 1), reconnect: make(chan struct{}, 1)}
	n.SetHub(c)
	if n.pairedProjects() {
		if err := n.loadWorkspaces(); err != nil {
			c.Close()
			return nil, err
		}
	}
	return c, nil
}

func wsURL(u string) string {
	u = strings.TrimRight(u, "/")
	switch {
	case strings.HasPrefix(u, "https://"):
		u = "wss://" + strings.TrimPrefix(u, "https://")
	case strings.HasPrefix(u, "http://"):
		u = "ws://" + strings.TrimPrefix(u, "http://")
	}
	if !strings.HasSuffix(u, "/api/node") {
		u += "/api/node"
	}
	return u
}

func (c *Client) enqueue(ctx context.Context, f Frame) error {
	if c.parent != nil {
		return c.parent.report(f)
	}
	b, err := json.Marshal(f)
	if err != nil {
		return err
	}
	if _, err := c.db.ExecContext(ctx, `INSERT INTO outbox (frame) VALUES (?)`, string(b)); err != nil {
		return fmt.Errorf("outbox: %w", err)
	}
	select {
	case c.kick <- struct{}{}:
	default:
	}
	return nil
}

// SessionEvent implements Hub (durably queued).
func (c *Client) SessionEvent(ctx context.Context, taskID string, ev agent.Event) error {
	return c.enqueue(ctx, Frame{Type: "event", Kind: "session_event", TaskID: taskID, Event: &ev})
}

// ApprovalRequest implements Hub (durably queued).
func (c *Client) ApprovalRequest(ctx context.Context, req ApprovalReq) error {
	return c.enqueue(ctx, Frame{Type: "event", Kind: "approval_request", TaskID: req.TaskID, Approval: &req})
}

// OutsideSessions implements outsideReporter: keep the latest snapshot and
// send it now if the link is up (otherwise on the next connect).
func (c *Client) OutsideSessions(_ context.Context, _ string, list []OutsideSession) error {
	if c.parent != nil {
		return c.parent.report(outsideFrame(list))
	}
	c.mu.Lock()
	defer c.mu.Unlock() // held while sending: snapshots go out in order
	c.outside, c.hasOut = list, true
	if c.conn == nil {
		return nil
	}
	return c.conn.send(outsideFrame(list))
}

func outsideFrame(list []OutsideSession) Frame {
	if list == nil {
		list = []OutsideSession{} // "outside":[] (not omitted): the list is empty now
	}
	return Frame{Type: "outside", Outside: list}
}

// Run keeps the link up until ctx is done (exponential backoff 1s → 30s).
func (c *Client) Run(ctx context.Context) error {
	if c.local {
		// A different Hub selection ends Run. A hot swap only ends session.
		defer c.clearLocalQuota("")
	}
	backoff := time.Second
	for {
		start := time.Now()
		err := c.session(ctx)
		if c.local {
			backoff = 100 * time.Millisecond
		}
		if ctx.Err() != nil {
			return ctx.Err()
		}
		if !c.local && time.Since(start) > time.Minute {
			backoff = time.Second // was healthy for a while
		}
		slog.Warn("hub link down, reconnecting", "err", err, "in", backoff)
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-c.reconnect:
			backoff = time.Second
			continue
		case <-time.After(backoff):
		}
		backoff = min(backoff*2, 30*time.Second)
	}
}

type wsConn struct {
	*websocket.Conn
	mu sync.Mutex
}

func (w *wsConn) send(f Frame) error {
	w.mu.Lock()
	defer w.mu.Unlock()
	_ = w.SetWriteDeadline(time.Now().Add(15 * time.Second))
	return w.WriteJSON(f)
}

func (w *wsConn) sendRaw(b []byte) error {
	w.mu.Lock()
	defer w.mu.Unlock()
	_ = w.SetWriteDeadline(time.Now().Add(15 * time.Second))
	return w.WriteMessage(websocket.TextMessage, b)
}

func (c *Client) session(ctx context.Context) error {
	h := http.Header{}
	if c.token != "" {
		h.Set("Authorization", "Bearer "+c.token)
	}
	d := websocket.Dialer{HandshakeTimeout: 15 * time.Second, Proxy: http.ProxyFromEnvironment}
	target := c.hubURL
	if c.Tunnel != nil {
		target = "ws://paired/api/node"
		h = nil
		d.Proxy = nil
		d.NetDialContext = func(ctx context.Context, _, _ string) (net.Conn, error) { return c.Tunnel(ctx) }
	}
	raw, resp, err := d.DialContext(ctx, target, h)
	if err != nil {
		if resp != nil {
			return fmt.Errorf("dial %s: %w (HTTP %d)", c.hubURL, err, resp.StatusCode)
		}
		return fmt.Errorf("dial %s: %w", c.hubURL, err)
	}
	conn := &wsConn{Conn: raw}
	defer conn.Close()
	stop := context.AfterFunc(ctx, func() { conn.Close() })
	defer stop()

	c.mu.Lock()
	revision := c.infoRevision
	c.mu.Unlock()
	info, readings, err := c.describe(ctx)
	if err != nil {
		return err
	}
	hello := Frame{Type: "hello", Node: c.node.Name(), Info: &info, Recovery: true, OutboxID: c.outboxID}
	if c.local {
		hello.LocalQuotas = readings
	}
	if err := conn.send(hello); err != nil {
		return err
	}
	_ = conn.SetReadDeadline(time.Now().Add(15 * time.Second))
	var welcome Frame
	if err := conn.ReadJSON(&welcome); err != nil || welcome.Type != "welcome" {
		return fmt.Errorf("handshake: %v %+v", err, welcome)
	}
	if _, err := c.db.Exec(`DELETE FROM outbox WHERE seq <= ?`, welcome.Acked); err != nil {
		return err
	}
	slog.Info("hub link up", "hub", c.hubURL, "node", c.node.Name(), "hub_acked", welcome.Acked)
	// Send the latest snapshot and publish the connection in one step, so a
	// newer snapshot can't go out first and then be overwritten by this one.
	c.mu.Lock()
	if revision != c.infoRevision {
		c.mu.Unlock()
		return errors.New("执行器在连接期间发生变化，重新登记最新能力")
	}
	if c.hasOut {
		if err := conn.send(outsideFrame(c.outside)); err != nil {
			c.mu.Unlock()
			return err
		}
	}
	c.conn = conn
	c.mu.Unlock()
	defer func() {
		c.mu.Lock()
		if c.conn == conn {
			c.conn = nil
		}
		c.mu.Unlock()
	}()

	// Liveness: hub pings; we also ping. 60s without any frame = dead.
	conn.SetPongHandler(func(string) error { return conn.SetReadDeadline(time.Now().Add(60 * time.Second)) })
	conn.SetPingHandler(func(s string) error {
		_ = conn.SetReadDeadline(time.Now().Add(60 * time.Second))
		conn.mu.Lock()
		defer conn.mu.Unlock()
		return conn.WriteControl(websocket.PongMessage, []byte(s), time.Now().Add(5*time.Second))
	})

	errc := make(chan error, 2)
	sctx, cancel := context.WithCancel(ctx)
	defer cancel()
	go func() { errc <- c.writer(sctx, conn, welcome.Acked) }()
	go func() { errc <- c.reader(sctx, conn) }()
	err = <-errc
	cancel()
	conn.Close()
	// A previous run_turn must have registered its session or failed before
	// the next connection snapshots the queue.
	<-errc
	return err
}

// writer streams outbox frames in seq order.
func (c *Client) writer(ctx context.Context, conn *wsConn, after int64) error {
	ping := time.NewTicker(20 * time.Second)
	defer ping.Stop()
	// Snapshot BEFORE reading the outbox. A turn leaves sessions only after
	// its terminal event is enqueued. Therefore even one finishing during
	// replay is covered by either the snapshot or the ordered event stream.
	var active []string
	if c.fleet != nil {
		active = c.fleet.inventory()
	} else {
		c.node.mu.Lock()
		active = make([]string, 0, len(c.node.sessions))
		for id := range c.node.sessions {
			active = append(active, id)
		}
		c.node.mu.Unlock()
	}
	// Bound catch-up even when busy runtimes continuously append progress.
	var watermark int64
	if err := c.db.QueryRowContext(ctx, `SELECT IFNULL(MAX(seq),0) FROM outbox`).Scan(&watermark); err != nil {
		return err
	}
	sent := after
	for {
		rows, err := c.db.QueryContext(ctx, `SELECT seq, frame FROM outbox WHERE seq > ? ORDER BY seq LIMIT 200`, sent)
		if err != nil {
			return err
		}
		type item struct {
			seq   int64
			frame string
		}
		var batch []item
		for rows.Next() {
			var it item
			if err := rows.Scan(&it.seq, &it.frame); err != nil {
				rows.Close()
				return err
			}
			batch = append(batch, it)
		}
		rows.Close()
		if err := rows.Err(); err != nil {
			return err
		}
		for _, it := range batch {
			// Inject the outbox seq into the stored frame.
			var f map[string]json.RawMessage
			if err := json.Unmarshal([]byte(it.frame), &f); err != nil {
				return err
			}
			f["seq"], _ = json.Marshal(it.seq)
			b, _ := json.Marshal(f)
			if err := conn.sendRaw(b); err != nil {
				return err
			}
			sent = it.seq
		}
		if active != nil && sent >= watermark {
			if err := conn.send(Frame{Type: "synced", Active: active}); err != nil {
				return err
			}
			active = nil
		}
		if len(batch) == 200 {
			continue
		}
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-c.kick:
		case <-ping.C:
			conn.mu.Lock()
			err := conn.WriteControl(websocket.PingMessage, nil, time.Now().Add(5*time.Second))
			conn.mu.Unlock()
			if err != nil {
				return err
			}
		}
	}
}

func (c *Client) reader(ctx context.Context, conn *wsConn) error {
	var starting sync.WaitGroup
	defer starting.Wait()
	_ = conn.SetReadDeadline(time.Now().Add(60 * time.Second))
	for {
		var f Frame
		if err := conn.ReadJSON(&f); err != nil {
			return err
		}
		_ = conn.SetReadDeadline(time.Now().Add(60 * time.Second))
		switch f.Type {
		case "ack":
			if _, err := c.db.Exec(`DELETE FROM outbox WHERE seq <= ?`, f.Seq); err != nil {
				return err
			}
		case "req":
			if f.Method == "run_turn" {
				starting.Add(1)
			}
			go func(f Frame) {
				if f.Method == "run_turn" {
					defer starting.Done()
				}
				result, err := c.handle(ctx, f)
				res := Frame{Type: "res", ID: f.ID, OK: err == nil}
				if err != nil {
					res.Error = err.Error()
				} else if result != nil {
					res.Result, _ = json.Marshal(result)
				}
				if err := conn.send(res); err != nil {
					slog.Warn("send response", "err", err)
				}
			}(f)
		}
	}
}

func (c *Client) handle(ctx context.Context, f Frame) (any, error) {
	c.gate.RLock()
	defer c.gate.RUnlock()
	if c.retired {
		return nil, errors.New("节点正在切换 Hub")
	}
	if changesProjects(f.Method) {
		c.projectMu.Lock()
		defer c.projectMu.Unlock()
	}
	if c.fleet != nil {
		return c.fleet.dispatch(f)
	}
	result, err := c.dispatch(ctx, f, nil)
	if info, ok := result.(Info); ok && err == nil && changesProjects(f.Method) {
		c.publishInfo(info)
	}
	return result, err
}

func (c *Client) dispatch(ctx context.Context, f Frame, slot *sharedSlot) (any, error) {
	switch f.Method {
	case "run_turn":
		if c.local {
			var params LocalTurn
			if err := json.Unmarshal(f.Params, &params); err != nil {
				return nil, err
			}
			r := params.TurnReq
			r.Interactive, r.DeliveryDir = params.Interactive, params.DeliveryDir
			if params.Preview {
				r.Preview = func(text string) { c.preview(r.TaskID, text) }
			}
			return nil, c.node.runTurn(ctx, r, slot)
		}
		var r TurnReq
		if err := json.Unmarshal(f.Params, &r); err != nil {
			return nil, err
		}
		return nil, c.node.runTurn(ctx, r, slot)
	case "cancel":
		var p CancelParams
		if err := json.Unmarshal(f.Params, &p); err != nil {
			return nil, err
		}
		return nil, c.node.Cancel(p.TaskID)
	case "decide":
		var p DecideParams
		if err := json.Unmarshal(f.Params, &p); err != nil {
			return nil, err
		}
		return nil, c.node.Decide(p.ID, p.Allow, p.Reason)
	case "usage_quota":
		var runtime string
		if err := json.Unmarshal(f.Params, &runtime); err != nil {
			return nil, err
		}
		if c.local {
			return c.readLocalQuota(ctx, runtime), nil
		}
		return c.node.Quota(ctx, runtime), nil
	case "project_browse", "project_bind", "project_create", "project_tool", "project_models":
		return c.handleProject(ctx, f)
	case "model_catalog":
		var runtime string
		if err := json.Unmarshal(f.Params, &runtime); err != nil {
			return nil, err
		}
		return c.node.ProjectModels(ctx, runtime, "")
	case "outside_native":
		var q NativeQuery
		if err := json.Unmarshal(f.Params, &q); err != nil {
			return nil, err
		}
		return c.node.NativeView(ctx, q)
	case "outside_control":
		var r ControlRequest
		if err := json.Unmarshal(f.Params, &r); err != nil {
			return nil, err
		}
		if !c.local && (r.Action == "owner" || r.Action == "abort") {
			return nil, errors.New("本人输入仅允许本机提交")
		}
		return nil, c.node.ControlOutside(ctx, r)
	case "session_image":
		var request SessionImageRequest
		if err := json.Unmarshal(f.Params, &request); err != nil {
			return nil, err
		}
		return c.node.SessionImage(ctx, request)
	case "outside_search":
		var request OutsideSearch
		if err := json.Unmarshal(f.Params, &request); err != nil {
			return nil, err
		}
		return c.node.SearchOutside(ctx, request)
	case "outside_events":
		var p OutsideEventsParams
		if err := json.Unmarshal(f.Params, &p); err != nil {
			return nil, err
		}
		evs, err := c.node.OutsideEvents(p.ID, p.After)
		if evs == nil {
			evs = []OutsideEvent{}
		}
		return evs, err
	}
	if c.local {
		return c.handleLocal(ctx, f)
	}
	return nil, errors.New("unknown method " + f.Method)
}

// Close closes the outbox.
func (c *Client) Close() error { return c.db.Close() }

// Retire prevents new RPCs from racing with a Hub change. A failed commit
// leaves the original connection available.
func (c *Client) Retire(commit func() error) error {
	if !c.gate.TryLock() {
		return errors.New("正在处理请求，请稍后切换")
	}
	defer c.gate.Unlock()
	guard := c.node.PauseForHubChange
	if c.fleet != nil {
		guard = c.fleet.guard
	}
	if err := guard(commit); err != nil {
		return err
	}
	c.retired = true
	return nil
}
func (c *Client) Online() bool { c.mu.Lock(); defer c.mu.Unlock(); return c.conn != nil }

// Reconnect wakes the existing session loop. It never creates a second
// client, changes the pinned Hub, or replays an RPC.
func (c *Client) Reconnect() {
	c.mu.Lock()
	conn := c.conn
	c.mu.Unlock()
	if conn != nil {
		conn.Close()
	}
	select {
	case c.reconnect <- struct{}{}:
	default:
	}
}
