package nodeupdate

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net"
	"os"
	"path/filepath"
	"sync"
	"syscall"
	"time"
)

type WorkerStatus struct {
	PID      int    `json:"pid"`
	Version  string `json:"version"`
	SHA256   string `json:"sha256"`
	Tasks    int    `json:"tasks"`
	Watching bool   `json:"outside_owner,omitempty"`
}

type Status struct {
	HostPID         int            `json:"host_pid"`
	HostVersion     string         `json:"host_version"`
	Current         WorkerStatus   `json:"current"`
	Draining        []WorkerStatus `json:"draining,omitempty"`
	MaxConcurrent   int            `json:"max_concurrent"`
	ApprovalTimeout string         `json:"approval_timeout"`
	Discovery       bool           `json:"discovery"`
	Control         bool           `json:"control"`
	History         bool           `json:"history"`
	Rollback        bool           `json:"rollback_available"`
	ConfigError     string         `json:"config_error,omitempty"`
	Error           string         `json:"error,omitempty"`
}

// Apply must validate the complete change before publishing it. A failure
// leaves all live workers and the previous rollback point untouched.
type Target interface {
	Apply(*Image, []byte) error
	Status() Status
}

// ErrInUse distinguishes a transient handover conflict from an invalid
// configuration. Only configuration reloads retry, never program switches.
var ErrInUse = errors.New("节点正在使用，稍后自动重试配置")

type Service struct {
	current, previous               *Image
	dir, sockets, config, installed string
	lock                            *os.File
	listener                        net.Listener
	lastError                       string
}

// Open pins the original installation path. Neither a Hub, nor a remote
// client, nor the command socket can specify a different program to execute.
func Open(dataDir, config, initial, installed string) (*Service, error) {
	dir, err := root(dataDir, true)
	if err != nil {
		return nil, err
	}
	lock, err := os.OpenFile(filepath.Join(dir, "lock"), os.O_CREATE|os.O_RDWR, 0600)
	if err != nil {
		return nil, err
	}
	if err := syscall.Flock(int(lock.Fd()), syscall.LOCK_EX|syscall.LOCK_NB); err != nil {
		lock.Close()
		return nil, errors.New("节点数据目录已在使用或无法加锁")
	}
	s := &Service{lock: lock, config: config, installed: installed}
	ok := false
	defer func() {
		if !ok {
			s.Close()
		}
	}()
	s.dir, err = os.MkdirTemp(dir, "run-")
	if err != nil {
		return nil, err
	}
	s.current, err = snapshot(s.dir, initial)
	if err != nil {
		return nil, err
	}
	s.sockets, err = os.MkdirTemp("/tmp", "moki-node-")
	if err != nil {
		return nil, err
	}
	addr := filepath.Join(s.sockets, "control")
	s.listener, err = net.Listen("unix", addr)
	if err != nil {
		return nil, err
	}
	if err = os.WriteFile(filepath.Join(dir, "control"), []byte(addr), 0600); err != nil {
		return nil, err
	}
	ok = true
	return s, nil
}
func (s *Service) Initial() *Image { return s.current }
func (s *Service) Close() {
	if s.listener != nil {
		_ = s.listener.Close()
	}
	if s.sockets != "" {
		os.RemoveAll(s.sockets)
	}
	s.current.release()
	s.previous.release()
	if s.dir != "" {
		os.Remove(filepath.Join(filepath.Dir(s.dir), "control"))
		os.Remove(s.dir)
	}
	if s.lock != nil {
		_ = s.lock.Close()
	}
}

func valid(op string) bool {
	switch op {
	case "status", "reload", "upgrade", "rollback":
		return true
	}
	return false
}

func (s *Service) apply(target Target, op string, raw []byte) error {
	if !valid(op) {
		return errors.New("未知节点操作")
	}
	if op == "status" {
		return nil
	}
	if len(bytes.TrimSpace(raw)) == 0 {
		return errors.New("无法读取有效配置，保留当前设置")
	}
	next := s.current
	switch op {
	case "upgrade":
		var err error
		next, err = snapshot(s.dir, s.installed)
		if err != nil {
			return fmt.Errorf("无法读取新程序，请检查安装路径和文件权限: %w", err)
		}
		if next.Digest == s.current.Digest {
			next.release()
			next = s.current
		}
	case "rollback":
		if s.previous == nil {
			return errors.New("当前没有可回退的节点版本")
		}
		next = s.previous
	}
	if err := target.Apply(next, raw); err != nil {
		if op == "upgrade" && next != s.current {
			next.release()
		}
		return err
	}
	if next != s.current {
		if op == "upgrade" {
			s.previous.release()
		}
		s.previous, s.current = s.current, next
	}
	return nil
}

type request struct {
	op   string
	done chan Status
}

type controlQueue struct {
	requests  chan request
	switching sync.Mutex
}

// Serve serializes CLI operations and stable saves (including editor renames).
// A transient empty/partial write can never fall back to startup defaults.
func (s *Service) Serve(ctx context.Context, target Target) error {
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	queue := controlQueue{requests: make(chan request)}
	errs := make(chan error, 1)
	defer s.listener.Close()
	go func() {
		for {
			c, err := s.listener.Accept()
			if err != nil {
				errs <- err
				return
			}
			go queue.handle(ctx, c)
		}
	}()
	tick := time.NewTicker(500 * time.Millisecond)
	defer tick.Stop()
	var last []byte
	stable := false
	var retry time.Time
	apply := func(op string, raw []byte) error {
		err := s.apply(target, op, raw)
		if op == "reload" || err == nil && op != "status" {
			s.lastError = ""
			if err != nil {
				s.lastError = err.Error()
			}
		}
		return err
	}
	for {
		select {
		case <-ctx.Done():
			return nil
		case err := <-errs:
			return err
		case req := <-queue.requests:
			var raw []byte
			if req.op != "status" {
				raw, _ = os.ReadFile(s.config)
			}
			err := apply(req.op, raw)
			st := target.Status()
			st.HostPID, st.HostVersion = os.Getpid(), Version()
			st.ConfigError, st.Rollback = s.lastError, s.previous != nil
			if err != nil {
				st.Error = err.Error()
			}
			req.done <- st
		case <-tick.C:
			raw, _ := os.ReadFile(s.config)
			if !bytes.Equal(last, raw) {
				last = raw
				stable = false
				retry = time.Time{}
				continue
			}
			if stable || time.Now().Before(retry) {
				continue
			}
			stable = true
			previous := s.lastError
			if err := apply("reload", raw); err != nil {
				if errors.Is(err, ErrInUse) {
					stable = false
					retry = time.Now().Add(3 * time.Second)
				}
				if s.lastError != previous {
					slog.Warn("节点配置未应用，继续使用上一份有效配置", "原因", err)
				}
			} else if previous != "" {
				slog.Info("节点配置已恢复")
			}
		}
	}
}

func (q *controlQueue) handle(ctx context.Context, c net.Conn) {
	defer c.Close()
	_ = c.SetReadDeadline(time.Now().Add(3 * time.Second))
	req := request{done: make(chan Status, 1)}
	if err := json.NewDecoder(io.LimitReader(c, 128)).Decode(&req.op); err != nil {
		return
	}
	if st, ok := q.submit(ctx, c, req); ok {
		_ = c.SetWriteDeadline(time.Now().Add(3 * time.Second))
		_ = json.NewEncoder(c).Encode(st)
	}
}

func (q *controlQueue) submit(ctx context.Context, c net.Conn, req request) (Status, bool) {
	// A busy event loop might just be reading the config or answering status.
	// Reserve one program switch through completion, so a second rollback can
	// never queue behind the first and silently undo it.
	var abandoned <-chan struct{}
	if req.op == "upgrade" || req.op == "rollback" {
		if !q.switching.TryLock() {
			return Status{Error: "节点正在更新，请稍后核对状态"}, true
		}
		defer q.switching.Unlock()
		// If the CLI exits while waiting for admission, drop the request.
		// Once accepted, finish the switch even if its caller disconnects.
		gone := make(chan struct{})
		abandoned = gone
		_ = c.SetReadDeadline(time.Time{})
		go func() {
			_, _ = io.Copy(io.Discard, io.LimitReader(c, 128))
			close(gone)
		}()
	}
	select {
	case <-abandoned:
		return Status{}, false
	case <-ctx.Done():
		return Status{}, false
	case <-time.After(45 * time.Second):
		return Status{Error: "节点繁忙，未开始操作，请核对状态后重试"}, true
	case q.requests <- req:
	}
	select {
	case <-ctx.Done():
		return Status{}, false
	case st := <-req.done:
		return st, true
	}
}

func Command(ctx context.Context, dataDir, op string) (Status, error) {
	var st Status
	if !valid(op) {
		return st, errors.New("请使用 status、reload、upgrade 或 rollback")
	}
	dir, err := root(dataDir, false)
	if err != nil {
		return st, errors.New("未找到支持热更新的节点，请核对配置。首次升级请在空闲后完整重启")
	}
	addr, err := os.ReadFile(filepath.Join(dir, "control"))
	if err != nil {
		return st, errors.New("未找到运行中的节点，请核对配置和启动状态")
	}
	c, err := (&net.Dialer{}).DialContext(ctx, "unix", string(addr))
	if err != nil {
		return st, errors.New("节点更新服务未连接，请核对启动版本")
	}
	defer c.Close()
	stop := context.AfterFunc(ctx, func() { c.Close() })
	defer stop()
	if err := json.NewEncoder(c).Encode(op); err != nil {
		return st, err
	}
	if err := json.NewDecoder(c).Decode(&st); err != nil {
		return st, err
	}
	if st.Error != "" {
		return st, errors.New(st.Error)
	}
	return st, nil
}
