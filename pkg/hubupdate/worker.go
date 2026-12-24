// Package hubupdate manages a stable listening socket and independently
// replaceable child processes on macOS and Linux. It has no application or
// database dependencies. Only a local CLI can request a handover.
package hubupdate

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"os"
	"os/exec"
	"os/signal"
	"runtime/debug"
	"syscall"
	"time"
)

const (
	Hub       = "hub"
	Node      = "node"
	Check     = "check"
	protocol  = 1
	WorkerArg = "internal-worker"
)

// Worker receives all handles from the original launcher. Control messages
// never use a public HTTP endpoint or a credential in the command line.
type Worker struct {
	Role, Config, SocketDir  string
	Installed                string `json:",omitempty"`
	NodeEnabled, Open, Debug bool
	Protocol                 int
	HTTP, Link               net.Listener `json:"-"`
	// Entry is a host-provided marker for the frontend supplied by this build.
	Entry   string `json:"-"`
	Preview bool   `json:"-"`
	// BeforeUpgrade runs only for a planned handover, never for a full
	// shutdown. A refusal keeps the old Hub and its listeners intact.
	BeforeUpgrade func() error `json:"-"`
	ready         *os.File
	initialized   chan struct{}
}

type Identity struct {
	Entry    string `json:"entry,omitempty"`
	Preview  bool   `json:"preview,omitempty"`
	Role     string `json:"role"`
	PID      int    `json:"pid"`
	Version  string `json:"version"`
	Protocol int    `json:"protocol"`
}

// Older workers send only the embedded fields. A rejected candidate can
// return its diagnostic over the same local pipe without simulating readiness.
type startupReply struct {
	Identity
	Error string `json:"error,omitempty"`
}

// Ready must be called after the host has initialized its resources.
func (w *Worker) Ready() error {
	id := Identity{Entry: w.Entry, Preview: w.Preview, Role: w.Role, PID: os.Getpid(), Version: "dev", Protocol: protocol}
	if info, ok := debug.ReadBuildInfo(); ok {
		for _, s := range info.Settings {
			switch s.Key {
			case "vcs.revision":
				id.Version = s.Value
			case "vcs.modified":
				if s.Value == "true" {
					id.Version += "-dirty"
				}
			}
		}
	}
	close(w.initialized)
	return json.NewEncoder(w.ready).Encode(id)
}

func inherit(fd uintptr) (net.Listener, error) {
	f := os.NewFile(fd, "inherited listener")
	if f == nil {
		return nil, errors.New("listener missing")
	}
	defer f.Close()
	return net.FileListener(f)
}

// RunWorker ties the child to the launcher's lifetime. EOF on the control
// pipe also handles an unexpectedly lost parent without polling its PID.
func RunWorker(run func(context.Context, *Worker) error) error {
	w := Worker{initialized: make(chan struct{})}
	in := json.NewDecoder(os.Stdin)
	if err := in.Decode(&w); err != nil || w.Protocol != protocol ||
		(w.Role != Hub && w.Role != Node && w.Role != Check) || w.SocketDir == "" {
		return errors.New("无效的工作进程启动参数")
	}
	syscall.CloseOnExec(3)
	w.ready = os.NewFile(3, "ready")
	if w.ready == nil {
		return errors.New("missing readiness pipe")
	}
	defer w.ready.Close()
	if w.Role == Hub {
		var err error
		w.HTTP, err = inherit(4)
		if err != nil {
			return err
		}
		defer w.HTTP.Close()
		if w.NodeEnabled {
			w.Link, err = inherit(5)
			if err != nil {
				return err
			}
			defer w.Link.Close()
		}
	}
	ctx, cancel := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer cancel()
	go func() {
		defer cancel()
		var op string
		for in.Decode(&op) == nil {
			if op != "prepare" || w.Role != Hub {
				return
			}
			select {
			case <-ctx.Done():
				return
			case <-w.initialized:
			}
			var reason string
			if w.BeforeUpgrade != nil {
				if err := w.BeforeUpgrade(); err != nil {
					reason = err.Error()
				}
			}
			if json.NewEncoder(w.ready).Encode(reason) != nil {
				return
			}
		}
	}()
	err := run(ctx, &w)
	if err != nil {
		select {
		case <-w.initialized:
		default:
			_ = json.NewEncoder(w.ready).Encode(startupReply{Error: err.Error()})
		}
	}
	return err
}

type child struct {
	Identity
	image  string
	cmd    *exec.Cmd
	in     io.WriteCloser
	out    *os.File
	exited chan struct{}
	err    error // published by close(exited)
}

// The preflight process has already exited. Ask the serving Hub to
// atomically check and suspend work which cannot leave that process.
func (c *child) prepare() error {
	if err := c.out.SetReadDeadline(time.Now().Add(20 * time.Second)); err != nil {
		return err
	}
	if err := json.NewEncoder(c.in).Encode("prepare"); err != nil {
		return err
	}
	var reason string
	if err := json.NewDecoder(c.out).Decode(&reason); err != nil {
		return err
	}
	if reason != "" {
		return errors.New(reason)
	}
	return nil
}

func (c *child) stop() error {
	if c == nil {
		return nil
	}
	_ = c.in.Close()
	select {
	case <-c.exited:
		return c.err
	case <-time.After(25 * time.Second):
		return fmt.Errorf("%s 进程仍在退出，未启动第二个实例", c.Role)
	}
}

func (s *supervisor) start(role, image string, open bool) (*child, error) {
	w := Worker{Protocol: protocol, Role: role, Config: s.Config, SocketDir: s.sockets, NodeEnabled: s.NodeEnabled, Open: open, Debug: s.Debug}
	if role == Node {
		w.Installed = s.Executable
	}
	r, ready, err := os.Pipe()
	if err != nil {
		return nil, err
	}
	defer ready.Close()
	keep := false
	defer func() {
		if !keep {
			r.Close()
		}
	}()
	c := &child{image: image, cmd: exec.Command(image, WorkerArg), exited: make(chan struct{})}
	cmd := c.cmd
	cmd.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
	cmd.Stdout, cmd.Stderr = os.Stdout, os.Stderr
	cmd.ExtraFiles = []*os.File{ready}
	if role == Hub {
		cmd.ExtraFiles = append(cmd.ExtraFiles, s.httpFile)
		if w.NodeEnabled {
			cmd.ExtraFiles = append(cmd.ExtraFiles, s.linkFile)
		}
	}
	if role == Node && s.NodeEnv != nil {
		cmd.Env = s.NodeEnv
	}
	c.in, err = cmd.StdinPipe()
	if err != nil {
		return nil, err
	}
	if err = cmd.Start(); err != nil {
		c.in.Close()
		return nil, err
	}
	ready.Close()
	go func() { c.err = cmd.Wait(); close(c.exited) }()
	abort := func(err error) (*child, error) {
		c.in.Close()
		select {
		case <-c.exited:
		case <-time.After(10 * time.Second):
			// Only a candidate that never became ready may be terminated.
			_ = cmd.Process.Kill()
			<-c.exited
		}
		return nil, fmt.Errorf("%s 启动失败，请检查日志: %w", role, err)
	}
	if err = json.NewEncoder(c.in).Encode(w); err != nil {
		return abort(err)
	}
	if err = r.SetReadDeadline(time.Now().Add(60 * time.Second)); err != nil {
		return abort(err)
	}
	var reply startupReply
	if err = json.NewDecoder(r).Decode(&reply); err != nil {
		return abort(err)
	}
	if reply.Error != "" {
		return abort(errors.New(reply.Error))
	}
	c.Identity = reply.Identity
	if c.Protocol != protocol || c.Role != role || c.PID != cmd.Process.Pid {
		return abort(errors.New("进程协议不兼容"))
	}
	if role == Hub {
		c.out, keep = r, true
		go func() { <-c.exited; r.Close() }()
	}
	return c, nil
}
