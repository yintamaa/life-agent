package node

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"syscall"
	"time"

	"github.com/yintamaa/life-agent/internal/node/agyacp"
	"github.com/yintamaa/life-agent/internal/node/agyterminal"
	"github.com/yintamaa/life-agent/internal/node/persona"
	"github.com/yintamaa/life-agent/pkg/agent"
)

// Control is the node's view of one explicitly joined live session. Lease
// changes on each join. A previous tab cannot act on a later connection.
type Control struct {
	Features   []string        `json:"features,omitempty"`
	Reconnect  string          `json:"reconnect,omitempty"`
	OwnerInput bool            `json:"owner_input,omitempty"`
	TurnID     string          `json:"turn_id,omitempty"`
	Channel    string          `json:"channel"`
	Lease      string          `json:"lease,omitempty"`
	Pending    []OutsidePrompt `json:"pending,omitempty"`
}

type OutsideQuestion struct {
	Multi    bool     `json:"multi,omitempty"`
	ID       string   `json:"id"`
	Question string   `json:"question"`
	Options  []string `json:"options,omitempty"`
}
type OutsidePrompt struct {
	ID        string            `json:"id"`
	Title     string            `json:"title"`
	Detail    string            `json:"detail"`
	Questions []OutsideQuestion `json:"questions,omitempty"`
}
type ControlRequest struct {
	Effort         string            `json:"effort,omitempty"`
	Model          string            `json:"model,omitempty"`
	PreviousEffort string            `json:"previous_effort,omitempty"`
	Channel        string            `json:"channel,omitempty"`
	ID             string            `json:"id"`
	Images         []string          `json:"images,omitempty"`
	Skill          string            `json:"skill,omitempty"`
	TurnID         string            `json:"turn_id,omitempty"`
	Action         string            `json:"action"`
	Lease          string            `json:"lease"`
	Text           string            `json:"text"`
	Request        string            `json:"request"`
	Answers        map[string]string `json:"answers"`
	State          string            `json:"state"`
	TurnAt         time.Time         `json:"turn_at"`
}

type waitingPrompt struct {
	OutsidePrompt
	answer func(ControlRequest) error
}
type joinedSession struct {
	channel, peer string
	started       time.Time
	socketAlive   func() bool
	owner         ownerBridge
	native        nativeState
	closed        bool
	pid           int
	lease         string
	cx            *codexClient
	agy           *agyacp.Client
	agyCwd        string
	stop          func()
	done          <-chan struct{}
	mu            sync.Mutex
	pending       map[string]waitingPrompt
	wake          func()
}

func nonce() string {
	var b [16]byte
	rand.Read(b[:])
	return hex.EncodeToString(b[:])
}

func privateSocket(path string) bool {
	f, err := os.Stat(path)
	if err != nil || f.Mode()&os.ModeSocket == 0 || f.Mode().Perm()&0022 != 0 {
		return false
	}
	owner, ok := f.Sys().(*syscall.Stat_t)
	return ok && int(owner.Uid) == os.Getuid()
}

func (s *outsideScanner) notify() {
	select {
	case s.wake <- struct{}{}:
	default:
	}
}

func (s *outsideScanner) refreshAttachments(list []OutsideSession) {
	s.mu.Lock()
	defer s.mu.Unlock()
	for index, session := range list {
		if session.Runtime != "codex" || session.State == OutsideStopped || session.Control == nil {
			continue
		}
		joined := s.joined[session.ID]
		if joined == nil && session.Control.Lease != "" || joined != nil && joined.lease != session.Control.Lease {
			s.bindConnections(list[index : index+1])
		}
	}
}

func (o OutsideSession) processID() int {
	if o.Runtime == "codex" {
		return o.writerPID
	}
	return o.PID
}

func (s *outsideScanner) discoverControl(session *OutsideSession) {
	switch session.Runtime {
	case "claude-code":
		session.Control = nil
		if session.peer != "" && privateSocket(session.peer) {
			session.Control = controlFor("peer")
		}
	case "codex":
		session.Control = nil
		if privateSocket(s.codexSocket()) {
			session.Control = controlFor("app-server")
		}
	}
}

func (s *outsideScanner) bindConnections(list []OutsideSession) map[string]bool {
	live := map[string]bool{}
	for i := range list {
		o := &list[i]
		if o.Control == nil {
			continue
		}
		channel := o.Control.Channel
		o.Control = controlFor(channel)
		j := s.joined[o.ID]
		if j == nil || j.pid != o.processID() || j.channel != channel || j.peer != o.peer {
			continue
		}
		if channel == "peer" && (!o.StartedAt.Equal(j.started) || j.socketAlive == nil || !j.socketAlive()) {
			continue
		}
		select {
		case <-j.done:
			continue
		default:
		}
		live[o.ID] = true
		o.Control.Lease = j.lease
		j.mu.Lock()
		o.Control.OwnerInput = j.owner.available()
		if o.Control.OwnerInput {
			o.Control.TurnID = j.owner.turn
		}
		if j.closed {
			delete(live, o.ID)
			o.Control.Lease = ""
			j.mu.Unlock()
			continue
		}
		if j.agy != nil {
			o.State = OutsideIdle
			o.turnID = j.native.Turn
			o.Control.TurnID = o.turnID
			o.TurnAt = j.native.started
			if o.turnID != "" {
				o.State = OutsideWorking
			}
		}
		if j.cx != nil {
			v := &j.native
			if v.Turn != "" {
				if o.turnID != v.Turn || o.State == OutsideIdle {
					o.State = OutsideWorking
				}
				o.turnID = v.Turn
				if !v.started.IsZero() {
					o.TurnAt = v.started
				}
			} else if v.ended != "" && v.ended == o.turnID {
				o.State = OutsideIdle
			}
			o.Control.TurnID = o.turnID
		}
		for _, p := range j.pending {
			o.Control.Pending = append(o.Control.Pending, p.OutsidePrompt)
		}
		j.mu.Unlock()
		sort.Slice(o.Control.Pending, func(i, k int) bool { return o.Control.Pending[i].ID < o.Control.Pending[k].ID })
		if len(o.Control.Pending) > 0 {
			o.State = OutsideNeeds
		}
	}
	return live
}

func (s *outsideScanner) decorate(list []OutsideSession, observed map[string]*joinedSession) {
	if !s.control {
		return
	}
	for index := range list {
		s.discoverControl(&list[index])
	}
	var closing []*joinedSession
	s.mu.Lock()
	if list == nil {
		observed = s.joined
	}
	live := s.bindConnections(list)
	for id, j := range observed {
		if !live[id] && s.joined[id] == j {
			// A failed metadata/lock scan must not kill an in-flight ACP prompt.
			if j.agy != nil && list != nil {
				j.mu.Lock()
				active := j.native.Turn != ""
				j.mu.Unlock()
				if active {
					select {
					case <-j.done:
					default:
						continue
					}
				}
			}
			s.lost(id, j)
			closing = append(closing, j)
			delete(s.joined, id)
		}
	}
	for i, o := range list {
		if r := s.retries[o.ID]; r != nil && r.matches(o) && o.Control.Lease == "" {
			list[i].Control.Reconnect = r.token
		}
	}
	s.mu.Unlock()
	for _, joined := range closing {
		joined.stop()
	}
}

func (s *outsideScanner) controlSessions(ctx context.Context, request ControlRequest) []OutsideSession {
	id, codex := strings.CutPrefix(request.ID, "codex:")
	if !codex || (request.Action != "attach" && request.Action != "thread_effort" && request.Action != "turn_effort") {
		return s.scan(ctx)
	}
	s.mu.Lock()
	file := s.files[request.ID]
	joined := s.joined[request.ID]
	s.mu.Unlock()
	writer := file.writer
	if file.stopped || writer == nil || writer.pid <= 0 || !ValidOutsideID(id) {
		return nil
	}
	held, err := s.held(ctx, []string{writer.lock}, writer.pid)
	if err != nil || held[filepath.Base(writer.lock)] != writer.pid {
		return nil
	}
	session, ok := liveCodexSession(id, file.path, writer.pid)
	if !ok {
		return nil
	}
	sum := writer.sum
	if applyTranscript(&session, file.path, agent.ParseCodexRollout, &sum) == nil {
		return nil
	}
	s.discoverControl(&session)
	s.mu.Lock()
	defer s.mu.Unlock()
	current := s.files[request.ID]
	if current.writer == nil || current.writer.pid != writer.pid || current.path != file.path || s.joined[request.ID] != joined {
		return nil
	}
	list := []OutsideSession{session}
	s.bindConnections(list)
	return list
}

func (j *joinedSession) resolve(r ControlRequest) error {
	j.mu.Lock()
	defer j.mu.Unlock()
	var p waitingPrompt
	var key string
	for k, item := range j.pending {
		if item.ID == r.Request {
			key, p = k, item
			break
		}
	}
	if key == "" {
		return errors.New("请求已结束，请刷新")
	}
	if len(p.Questions) > 0 {
		if r.Action != "answer" {
			return errors.New("请回答问题")
		}
		for _, q := range p.Questions {
			if strings.TrimSpace(r.Answers[q.ID]) == "" {
				return errors.New("请逐项回答")
			}
		}
	} else if r.Action != "allow" && r.Action != "deny" {
		return errors.New("需要明确批准或拒绝")
	}
	delete(j.pending, key)
	return p.answer(r)
}

func (n *Node) ControlOutside(ctx context.Context, r ControlRequest) error {
	s := &n.outside
	if n.cfg.Outside.Disabled || !s.control {
		return errors.New("节点未开启外部会话控制")
	}
	s.acting.RLock()
	defer s.acting.RUnlock()
	n.mu.Lock()
	paused := n.paused
	n.mu.Unlock()
	if paused {
		return errors.New("节点已切换到其他 Hub")
	}
	if r.Action != "thread_effort" && r.Action != "turn_effort" && (r.Effort != "" || r.Model != "" || r.PreviousEffort != "") {
		return errors.New("请单独调整思考等级")
	}
	if r.Action == "detach" && r.Request != "" && r.Lease == "" {
		s.mu.Lock()
		defer s.mu.Unlock()
		if pending := s.retries[r.ID]; pending != nil && pending.token == r.Request {
			delete(s.retries, r.ID)
			if pending.cancel != nil {
				pending.cancel()
			}
			s.notify()
			return nil
		}
		return errors.New("重连状态已变化，请刷新")
	}
	if _, busy := s.inflight.LoadOrStore(r.ID, true); busy {
		return errors.New("正在处理该会话的另一项操作，请稍后再试")
	}
	defer s.inflight.Delete(r.ID)
	if r.Action == "thread_effort" || r.Action == "turn_effort" {
		s.mu.Lock()
		joined := s.joined[r.ID]
		s.mu.Unlock()
		if joined == nil || r.Lease == "" || joined.lease != r.Lease {
			return errors.New("连接已失效，请重新连接")
		}
	}
	refresh := true
	defer func() {
		if refresh {
			s.notify()
		}
	}()
	ctx, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()
	// Revalidate the registration, PID/start time and writer lock at action time.
	for _, o := range s.controlSessions(ctx, r) {
		if o.ID != r.ID || o.Control == nil {
			continue
		}
		s.mu.Lock()
		j := s.joined[o.ID]
		file := s.files[o.ID]
		s.mu.Unlock()
		if ctx.Err() != nil {
			return ctx.Err()
		}
		if r.Channel != "" && r.Channel != o.Control.Channel {
			return errors.New("会话通道已变化，请刷新后重试")
		}
		if r.Action == "attach" {
			if j != nil {
				return errors.New("已经连接，请刷新")
			}
			joined, err := s.connect(ctx, o)
			if err != nil {
				return err
			}
			s.mu.Lock()
			if joined.cx != nil {
				current := s.files[o.ID]
				if current.writer == nil || current.writer.pid != o.writerPID || current.path != file.path {
					s.mu.Unlock()
					joined.stop()
					return errors.New("会话状态已变化，请刷新后重试")
				}
			}
			if s.joined == nil {
				s.joined = map[string]*joinedSession{}
			}
			s.joined[o.ID] = joined
			delete(s.retries, o.ID)
			if joined.cx != nil && s.attached != nil {
				refresh = false
				select {
				case s.attached <- struct{}{}:
				default:
				}
			}
			s.mu.Unlock()
			return nil
		}
		if j == nil || j.lease != r.Lease || r.Lease == "" || o.Control.Lease != r.Lease {
			return errors.New("连接已失效，请重新连接")
		}
		if len(r.Images) > 0 && !o.Control.supports("images") || r.Skill != "" && !o.Control.supports("skills") || r.Action == "queue" && !o.Control.supports("queue") {
			return errors.New("原会话不支持该操作")
		}
		switch r.Action {
		case "thread_effort", "turn_effort":
			if !o.Control.supports("effort") || j.cx == nil || r.Channel != o.Control.Channel {
				return errors.New("此原会话不支持调整思考等级")
			}
			if o.State == OutsideNeeds || r.State != o.State || r.TurnID != o.Control.TurnID || !r.TurnAt.Equal(o.TurnAt) {
				return errors.New("会话状态已变化，请刷新后重试")
			}
			err := j.cx.updateEffort(ctx, r)
			refresh = err != nil
			return err
		case "detach":
			if j.agy != nil && o.State != OutsideIdle {
				return errors.New("请先中断 agy 当前轮次")
			}
			s.mu.Lock()
			delete(s.joined, o.ID)
			s.mu.Unlock()
			j.stop()
			return nil
		case "allow", "deny", "answer":
			if j.agy != nil {
				return s.actAgy(ctx, j, o, r)
			}
			return j.resolve(r)
		case "send", "queue", "owner":
			// An instruction meant for an active turn must not start a new one, or vice versa.
			if (j.cx != nil && r.TurnID != "" && r.TurnID != o.turnID) || r.State != o.State || !r.TurnAt.Equal(o.TurnAt) {
				return errors.New("原会话状态已变化，请确认后重新发送")
			}
		case "interrupt", "abort":
			if (r.TurnID != "" && r.TurnID != o.Control.TurnID) || o.State == OutsideIdle || !r.TurnAt.Equal(o.TurnAt) {
				return errors.New("轮次已变化，请刷新")
			}
		default:
			return errors.New("未知会话操作")
		}
		if j.agy != nil {
			return s.actAgy(ctx, j, o, r)
		}
		if j.channel == agyterminal.Channel {
			if r.Action != "send" && r.Action != "interrupt" {
				return errors.New("agy 终端仅支持发送和中断")
			}
			if r.Action == "send" && (o.State == OutsideNeeds || strings.TrimSpace(r.Text) == "" || len(r.Text) > 64<<10) {
				return errors.New("请先确认终端状态与消息内容")
			}
			return agyterminal.Act(ctx, j.peer, o.SessionID, r.Action, r.Text)
		}
		route, err := persona.Resolve(o.Control.Channel, r.Action, o.State != OutsideIdle)
		if err != nil {
			return err
		}
		if r.Action != "interrupt" && r.Action != "abort" {
			if o.State == OutsideNeeds {
				return errors.New("请先处理等待中的确认")
			}
			if (strings.TrimSpace(r.Text) == "" && len(r.Images) == 0 && r.Skill == "") || len(r.Text) > 64<<10 {
				return errors.New("消息为空或超过 64 KiB")
			}
		}
		switch route {
		case persona.Owner:
			return j.submitOwner(ctx, o.SessionID, r.Text, "")
		case persona.Abort:
			if r.TurnID == "" || !o.Control.OwnerInput {
				return errors.New("未确认 Claude 当前轮次")
			}
			return j.submitOwner(ctx, o.SessionID, "", r.TurnID)
		case persona.Peer:
			return sendPeer(ctx, o, r, file.path, s.claudeDir)
		default:
			return j.cx.act(ctx, r, o, route)
		}
	}
	return errors.New("会话已离线或缺少本机控制通道")
}
func (s *outsideScanner) codexSocket() string {
	return filepath.Join(s.codexDir, "app-server-control", "app-server-control.sock")
}
