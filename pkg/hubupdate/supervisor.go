package hubupdate

import (
	"context"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net"
	"os"
	"path/filepath"
	"syscall"
	"time"
)

// Options describes a single installed application. Only the original
// executable path can supply updates. The host checks config compatibility.
type Options struct {
	DataDir, Config, Executable string
	NodeEnabled, Open, Debug    bool
	NodeEnv                     []string
	Validate                    func() error
}

type supervisor struct {
	Options
	dir, sockets, addr string
	httpFile, linkFile *os.File
	hub, node          *child
	previous           string
	requests           chan request
}

// Snapshot before launch so an atomic replacement of bin/lifeagent never
// invalidates a rollback or changes the hook executable of the active Node.
func (s *supervisor) snapshot() (string, error) {
	src, err := os.Open(s.Executable)
	if err != nil {
		return "", err
	}
	defer src.Close()
	info, err := src.Stat()
	if err != nil {
		return "", err
	}
	if !info.Mode().IsRegular() || info.Mode().Perm()&0111 == 0 || info.Mode().Perm()&0022 != 0 {
		return "", errors.New("更新文件须可执行且不可由组或其他用户修改")
	}
	dst, err := os.CreateTemp(s.dir, "release-")
	if err != nil {
		return "", err
	}
	defer dst.Close()
	_, err = io.Copy(dst, src)
	if err == nil {
		err = dst.Chmod(0700)
	}
	if err == nil {
		err = dst.Sync()
	}
	if e := dst.Close(); err == nil {
		err = e
	}
	if err != nil {
		os.Remove(dst.Name())
		return "", err
	}
	return dst.Name(), nil
}

func (s *supervisor) status() Status {
	st := Status{Supervisor: os.Getpid(), Address: s.addr, Rollback: s.previous != ""}
	if s.hub != nil {
		st.Hub = &s.hub.Identity
	}
	if s.node != nil {
		st.Node = &s.node.Identity
	}
	return st
}

func (s *supervisor) discard(path string) {
	if path != "" && path != s.previous && (s.node == nil || path != s.node.image) && (s.hub == nil || path != s.hub.image) {
		_ = os.Remove(path)
	}
}

func (s *supervisor) command(op string) error {
	if op == "status" {
		return nil
	}
	if op != "upgrade" && op != "rollback" {
		return errors.New("未知更新操作")
	}
	if s.Validate != nil {
		if err := s.Validate(); err != nil {
			return err
		}
	}
	next := s.previous
	if op == "upgrade" {
		var err error
		next, err = s.snapshot()
		if err != nil {
			return err
		}
		defer s.discard(next)
	}
	if next == "" {
		return errors.New("尚无可回退版本")
	}
	// Check the actual candidate against the worker protocol and latest
	// configuration without opening the store or running any connectors.
	check, err := s.start(Check, next, false)
	if err != nil {
		return fmt.Errorf("预检失败，原 Hub 仍在运行: %w", err)
	}
	if err := check.stop(); err != nil {
		return fmt.Errorf("预检未正常结束: %w", err)
	}
	old := s.hub
	if old != nil {
		if old.Entry != "" && check.Entry == "" {
			return errors.New("候选版本缺少工作台页面，请完整构建后重试")
		}
		if err := old.prepare(); err != nil {
			return fmt.Errorf("尚未切换 Hub: %w", err)
		}
		if err := old.stop(); err != nil {
			return err
		}
	}
	s.hub, err = s.start(Hub, next, false)
	if err != nil {
		if old == nil {
			return err
		}
		var rollbackErr error
		s.hub, rollbackErr = s.start(Hub, old.image, false)
		if rollbackErr != nil {
			s.previous = old.image
			return fmt.Errorf("切换及回退失败，执行器继续运行，请修复配置后重新升级: %w", errors.Join(err, rollbackErr))
		}
		return fmt.Errorf("新版启动失败，已恢复原 Hub: %w", err)
	}
	prior := s.previous
	if old != nil {
		s.previous = old.image
	} else {
		s.previous = ""
	}
	s.discard(prior)
	return nil
}

func exited(c *child) <-chan struct{} {
	if c == nil {
		return nil
	}
	return c.exited
}

// Supervise retains the listening descriptors across Hub upgrades. Only one
// Hub at a time may open the live database, dispatch jobs or accept requests.
// The Node is stopped last, and only on a full application shutdown.
func Supervise(ctx context.Context, tcp *net.TCPListener, opts Options) error {
	s := &supervisor{Options: opts, addr: tcp.Addr().String(), requests: make(chan request)}
	dir, err := privateDir(opts.DataDir)
	if err != nil {
		return err
	}
	lock, err := os.OpenFile(filepath.Join(dir, "lock"), os.O_CREATE|os.O_RDWR, 0600)
	if err != nil {
		return err
	}
	defer lock.Close()
	if err = syscall.Flock(int(lock.Fd()), syscall.LOCK_EX|syscall.LOCK_NB); err != nil {
		return fmt.Errorf("工作台数据目录已在使用或不能加锁: %w", err)
	}
	s.dir, err = os.MkdirTemp(dir, "run-")
	if err != nil {
		return err
	}
	defer os.RemoveAll(s.dir)
	// macOS AF_UNIX names are limited to 104 bytes. mkdtemp creates a
	// private directory; no agent or control port is opened on the network.
	s.sockets, err = os.MkdirTemp("/tmp", "moki-")
	if err != nil {
		return err
	}
	defer os.RemoveAll(s.sockets)
	s.httpFile, err = tcp.File()
	if err != nil {
		return err
	}
	defer s.httpFile.Close()
	if opts.NodeEnabled {
		ln, err := net.ListenUnix("unix", &net.UnixAddr{Net: "unix", Name: filepath.Join(s.sockets, "link")})
		if err != nil {
			return err
		}
		defer ln.Close()
		s.linkFile, err = ln.File()
		if err != nil {
			return err
		}
		defer s.linkFile.Close()
	}
	control := filepath.Join(s.sockets, "control")
	ln, err := net.Listen("unix", control)
	if err != nil {
		return err
	}
	defer ln.Close()
	image, err := s.snapshot()
	if err != nil {
		return err
	}
	if opts.NodeEnabled {
		s.node, err = s.start(Node, image, false)
		if err != nil {
			return err
		}
		defer func() {
			if e := s.node.stop(); e != nil {
				slog.Error("node stop", "err", e)
			}
		}()
	}
	s.hub, err = s.start(Hub, image, opts.Open)
	if err != nil {
		return err
	}
	defer func() {
		if e := s.hub.stop(); e != nil {
			slog.Error("hub stop", "err", e)
		}
	}()
	record := filepath.Join(dir, "control")
	if err := os.WriteFile(record, []byte(control), 0600); err != nil {
		return err
	}
	defer os.Remove(record)
	go s.control(ctx, ln)
	var hubCrash, nodeCrash time.Time
	for {
		select {
		case <-ctx.Done():
			return nil
		case req := <-s.requests:
			err := s.command(req.op)
			st := s.status()
			if err != nil {
				st.Error = err.Error()
			}
			req.reply <- st
		case <-exited(s.hub):
			image := s.hub.image
			slog.Error("Hub exited; keeping executor alive", "err", s.hub.err)
			s.hub = nil
			if time.Since(hubCrash) < time.Minute {
				if s.previous == "" {
					s.previous = image
					continue
				}
				image, s.previous = s.previous, ""
			}
			hubCrash = time.Now()
			if s.hub, err = s.start(Hub, image, false); err != nil {
				s.previous = image
				slog.Error("Hub recovery failed; use hub upgrade after repair", "err", err)
			}
		case <-exited(s.node):
			image := s.node.image
			slog.Error("local executor exited", "err", s.node.err)
			s.node = nil
			if time.Since(nodeCrash) < time.Minute {
				continue
			}
			nodeCrash = time.Now()
			if s.node, err = s.start(Node, image, false); err != nil {
				slog.Error("node recovery failed", "err", err)
			}
		}
	}
}
