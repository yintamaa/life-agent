package hubupdate

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"os"
	"path/filepath"
	"syscall"
	"time"
)

type Status struct {
	Supervisor int       `json:"supervisor"`
	Address    string    `json:"address"`
	Hub        *identity `json:"hub,omitempty"`
	Node       *identity `json:"node,omitempty"`
	Rollback   bool      `json:"rollback_available"`
	Error      string    `json:"error,omitempty"`
}

type request struct {
	op    string
	reply chan Status
}

func privateDir(dir string) (string, error) {
	dir = filepath.Join(dir, ".hub-update")
	if err := os.MkdirAll(dir, 0700); err != nil {
		return "", err
	}
	info, err := os.Lstat(dir)
	if err != nil {
		return "", err
	}
	if !info.IsDir() || info.Mode().Perm()&0077 != 0 || info.Sys().(*syscall.Stat_t).Uid != uint32(os.Geteuid()) {
		return "", errors.New("工作台更新目录须为本人所有且仅本人可访问")
	}
	return dir, nil
}

// Command accepts no executable path, command line, token or network address.
func Command(ctx context.Context, dataDir, op string) (Status, error) {
	var out Status
	if op != "status" && op != "upgrade" && op != "rollback" {
		return out, errors.New("请使用 status、upgrade 或 rollback")
	}
	path, err := os.ReadFile(filepath.Join(dataDir, ".hub-update", "control"))
	if err != nil {
		return out, fmt.Errorf("未找到运行中的新版工作台，请检查配置或先正常启动: %w", err)
	}
	conn, err := (&net.Dialer{}).DialContext(ctx, "unix", string(path))
	if err != nil {
		return out, fmt.Errorf("无法连接本机更新服务: %w", err)
	}
	defer conn.Close()
	stop := context.AfterFunc(ctx, func() { conn.Close() })
	defer stop()
	if err = json.NewEncoder(conn).Encode(op); err != nil {
		return out, err
	}
	if err = json.NewDecoder(conn).Decode(&out); err != nil {
		return out, err
	}
	if out.Error != "" {
		return out, errors.New(out.Error)
	}
	return out, nil
}

func (s *supervisor) control(ctx context.Context, ln net.Listener) {
	for {
		conn, err := ln.Accept()
		if err != nil {
			return
		}
		go func() {
			defer conn.Close()
			_ = conn.SetReadDeadline(time.Now().Add(3 * time.Second))
			req := request{reply: make(chan Status, 1)}
			if json.NewDecoder(conn).Decode(&req.op) != nil {
				return
			}
			select {
			case <-ctx.Done():
				return
			case s.requests <- req:
			default:
				_ = json.NewEncoder(conn).Encode(Status{Error: "正在切换工作台，请稍后检查状态"})
				return
			}
			select {
			case <-ctx.Done():
				return
			case st := <-req.reply:
				_ = json.NewEncoder(conn).Encode(st)
			}
		}()
	}
}
