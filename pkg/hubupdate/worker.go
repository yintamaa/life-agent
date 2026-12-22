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
	NodeEnabled, Open, Debug bool
	Protocol                 int
	HTTP, Link               net.Listener `json:"-"`
	ready                    *os.File
}

type identity struct {
	Role     string `json:"role"`
	PID      int    `json:"pid"`
	Version  string `json:"version"`
	Protocol int    `json:"protocol"`
}

// Ready must be called after the host has initialized its resources.
func (w *Worker) Ready() error {
	id := identity{Role: w.Role, PID: os.Getpid(), Version: "dev", Protocol: protocol}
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
	defer w.ready.Close()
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
	var w Worker
	if err := json.NewDecoder(os.Stdin).Decode(&w); err != nil || w.Protocol != protocol ||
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
	go func() { _, _ = io.Copy(io.Discard, os.Stdin); cancel() }()
	return run(ctx, &w)
}

type child struct {
	identity
	image  string
	cmd    *exec.Cmd
	in     io.WriteCloser
	exited chan struct{}
	err    error // published by close(exited)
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
	r, ready, err := os.Pipe()
	if err != nil {
		return nil, err
	}
	defer r.Close()
	defer ready.Close()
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
	if err = json.NewDecoder(r).Decode(&c.identity); err != nil {
		return abort(err)
	}
	if c.Protocol != protocol || c.Role != role || c.PID != cmd.Process.Pid {
		return abort(errors.New("进程协议不兼容"))
	}
	return c, nil
}
