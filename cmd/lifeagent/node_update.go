package main

import (
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"log/slog"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/yintamaa/life-agent/internal/config"
	"github.com/yintamaa/life-agent/internal/node"
	"github.com/yintamaa/life-agent/internal/pairlink"
	"github.com/yintamaa/life-agent/pkg/nodeupdate"
)

func nodeDir(c *config.Config) string {
	if c.Node.DataDir != "" {
		return node.ExpandHome(c.Node.DataDir)
	}
	return filepath.Join(c.DataDir, "node")
}

// Only the two existing editable values are returned to the settings UI.
// The client cannot select an operation, program, or data directory.
func nodeSettings(parent context.Context, cfg *config.Config) func(bool) *config.NodeValues {
	if !cfg.Node.Enabled {
		return nil
	}
	dir := nodeDir(cfg)
	return func(reload bool) *config.NodeValues {
		if reload {
			ctx, stop := context.WithTimeout(parent, 12*time.Second)
			_, _ = nodeupdate.Command(ctx, dir, "reload")
			stop()
		}
		ctx, stop := context.WithTimeout(parent, 2*time.Second)
		defer stop()
		st, err := nodeupdate.Command(ctx, dir, "status")
		if st.HostPID == 0 && !errors.Is(ctx.Err(), context.DeadlineExceeded) {
			return nil
		}
		timeout, parseErr := time.ParseDuration(st.ApprovalTimeout)
		return &config.NodeValues{MaxConcurrent: st.MaxConcurrent, ApprovalTimeout: timeout,
			Ready: err == nil && parseErr == nil && st.Current.PID > 0}
	}
}

type executorTarget struct {
	link *pairlink.Node
	read func([]byte) (node.Config, error)
}

func (t executorTarget) Apply(image *nodeupdate.Image, b []byte) error {
	cfg, err := t.read(b)
	if err != nil {
		return err
	}
	return t.link.ApplyExecutor(image, cfg)
}
func (t executorTarget) Status() nodeupdate.Status { return t.link.ExecutorStatus() }

func serveUpdates(parent context.Context, s *nodeupdate.Service, t executorTarget) func() {
	ctx, cancel := context.WithCancel(parent)
	done := make(chan struct{})
	go func() {
		defer close(done)
		if err := s.Serve(ctx, t); err != nil {
			slog.Error("节点更新服务停止", "err", err)
		}
	}()
	return func() { cancel(); <-done }
}

func nodeCommand(args []string, embedded bool) error {
	path := "node.yaml"
	if embedded {
		path = "config.yaml"
	}
	fs := flag.NewFlagSet("node", flag.ContinueOnError)
	fs.StringVar(&path, "config", path, "节点或工作台配置文件")
	dir := fs.String("node-data", "", "配置暂时无法读取时，可指定原节点数据目录")
	if err := fs.Parse(args[1:]); err != nil {
		return err
	}
	if fs.NArg() != 0 {
		return errors.New("未知节点更新参数")
	}
	if *dir == "" {
		if embedded {
			cfg, err := config.Load(path)
			if err != nil {
				return errors.New("无法读取工作台配置，请检查 YAML 或用 -node-data 指定原节点数据目录")
			}
			*dir = nodeDir(cfg)
		} else {
			cfg, err := config.LoadNode(path)
			if err != nil {
				return errors.New("无法读取节点配置，请检查 YAML 或用 -node-data 指定原节点数据目录")
			}
			*dir = cfg.DataDir
		}
	}
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Minute)
	defer cancel()
	op := strings.TrimSuffix(args[0], "-node")
	status, err := nodeupdate.Command(ctx, *dir, op)
	if status.HostPID != 0 {
		_ = json.NewEncoder(os.Stdout).Encode(status)
	}
	return err
}

func checkHostConfig(cfg, next *config.Config) error {
	if cfg.Listen != next.Listen || cfg.DataDir != next.DataDir || cfg.Node.Enabled != next.Node.Enabled {
		return errors.New("监听地址、数据目录或节点启用状态变化，请在任务结束后完整重启工作台")
	}
	if !cfg.Node.Enabled {
		return nil
	}
	if err := node.LiveConfig(cfg.Node.Config, next.Node.Config); err != nil {
		return err
	}
	ctx, cancel := context.WithTimeout(context.Background(), 45*time.Second)
	defer cancel()
	if _, err := nodeupdate.Command(ctx, nodeDir(cfg), "reload"); err != nil {
		return fmt.Errorf("节点预检未通过，原工作台保持运行: %w", err)
	}
	return nil
}
