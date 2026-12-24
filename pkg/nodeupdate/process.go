// Package nodeupdate handles local executor processes and immutable program
// images. The application owns task admission, events, and config validation.
package nodeupdate

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net/rpc"
	"net/rpc/jsonrpc"
	"os"
	"os/exec"
	"runtime/debug"
	"sync"
	"syscall"
	"time"
)

const WorkerArg = "internal-executor"

// Each direction has its own RPC stream so an in-flight task can request
// approval or report its result while the host is waiting on a different call.
// No socket, credential, command text or file path is passed on the network.
type pipe struct {
	io.ReadCloser
	io.WriteCloser
}

func (p pipe) Close() error { return errors.Join(p.ReadCloser.Close(), p.WriteCloser.Close()) }

type Process struct {
	*rpc.Client
	PID    int
	exited chan struct{}
	cmd    *exec.Cmd
	stop   sync.Once
}

func (p *Process) Done() <-chan struct{} { return p.exited }

// Stop may only be used for a failed candidate or an idle, retired worker.
func (p *Process) Stop() {
	p.stop.Do(func() {
		_ = p.Client.Close()
		select {
		case <-p.exited:
		case <-time.After(10 * time.Second):
			_ = p.cmd.Process.Kill()
			<-p.exited
		}
	})
}

// Start spawns a private copy of image. It is not ready to receive work until
// the caller has verified the host protocol and applied its initial config.
func Start(image *Image, callbacks any) (*Process, error) {
	srv := rpc.NewServer()
	if err := srv.RegisterName("Host", callbacks); err != nil {
		return nil, err
	}
	var ends []*os.File
	defer func() {
		for _, f := range ends {
			_ = f.Close()
		}
	}()
	for i := 0; i < 4; i++ {
		r, w, err := os.Pipe()
		if err != nil {
			return nil, err
		}
		ends = append(ends, r, w)
	}
	cmd := exec.Command(image.path, WorkerArg)
	cmd.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
	cmd.Stdout, cmd.Stderr = os.Stdout, os.Stderr
	cmd.ExtraFiles = []*os.File{ends[0], ends[3], ends[4], ends[7]}
	if err := cmd.Start(); err != nil {
		return nil, err
	}
	down, up := pipe{ends[2], ends[1]}, pipe{ends[6], ends[5]}
	ends = cmd.ExtraFiles
	p := &Process{Client: jsonrpc.NewClient(down), PID: cmd.Process.Pid, cmd: cmd, exited: make(chan struct{})}
	image.retain()
	go srv.ServeCodec(jsonrpc.NewServerCodec(up))
	go func() {
		_ = cmd.Wait()
		_ = p.Client.Close()
		image.release()
		close(p.exited)
	}()
	return p, nil
}

// Check is for a candidate that has never owned a job. Live tasks must not be
// retried on a timeout, even if their reply was lost.
func (p *Process) Check(ctx context.Context, request, reply any) error {
	// Even rpc.Go writes the request synchronously. A broken candidate can
	// fail to read a config larger than the pipe buffer.
	done := make(chan error, 1)
	go func() { done <- p.Call("Worker.Init", request, reply) }()
	select {
	case <-ctx.Done():
		_ = p.Client.Close()
		<-done
		return ctx.Err()
	case err := <-done:
		return err
	}
}

// Serve exposes only the host's worker methods on inherited private pipes.
// The executor uses callbacks for events and approvals, never the Hub's keys.
func Serve(build func(*rpc.Client) (any, func())) error {
	var f [4]*os.File
	for i := range f {
		fd := uintptr(i + 3)
		syscall.CloseOnExec(int(fd))
		f[i] = os.NewFile(fd, "executor pipe")
		if f[i] == nil {
			return errors.New("缺少执行器通信管道")
		}
		defer f[i].Close()
		if st, err := f[i].Stat(); err != nil || st.Mode()&os.ModeNamedPipe == 0 {
			return errors.New("执行器只能由本机启动器启动")
		}
	}
	back := jsonrpc.NewClient(pipe{f[2], f[3]})
	defer back.Close()
	receiver, cleanup := build(back)
	defer cleanup()
	srv := rpc.NewServer()
	if err := srv.RegisterName("Worker", receiver); err != nil {
		return err
	}
	srv.ServeCodec(jsonrpc.NewServerCodec(pipe{f[0], f[1]}))
	return nil
}

func Version() string {
	v := "dev"
	if b, ok := debug.ReadBuildInfo(); ok {
		for _, s := range b.Settings {
			if s.Key == "vcs.revision" {
				v = s.Value
			}
			if s.Key == "vcs.modified" && s.Value == "true" {
				v = fmt.Sprintf("%s-dirty", v)
			}
		}
	}
	return v
}
