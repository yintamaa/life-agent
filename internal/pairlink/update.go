package pairlink

import (
	"context"
	"errors"
	"path/filepath"

	"github.com/yintamaa/life-agent/internal/node"
	"github.com/yintamaa/life-agent/pkg/nodeupdate"
)

// ApplyExecutor serializes a version change with pairing selection. Keep both
// templates in sync so switching back never reinstates a retired permission.
func (n *Node) ApplyExecutor(image *nodeupdate.Image, next node.Config) error {
	n.Lock()
	defer n.Unlock()
	if err := node.LiveConfig(n.base, next); err != nil {
		return err
	}
	if n.running == nil || n.running.fleet == nil {
		return errors.New("请先连接目标 Hub 后再重新加载节点")
	}
	remote := next
	remote.Name = n.cfg.Name
	effective := next
	if id := n.data.Active; id != "local" {
		effective = remote
		if effective.Outside.LocalOnly {
			effective.Outside.Disabled = true
		}
		if id != "legacy" {
			effective.DataDir = filepath.Join(effective.DataDir, "hubs", id)
		}
	}
	if err := n.running.fleet.Apply(image, effective); err != nil {
		return err
	}
	n.base, n.cfg, n.image = next, remote, image
	return nil
}

func (n *Node) ExecutorStatus() nodeupdate.Status {
	n.Lock()
	defer n.Unlock()
	if n.running == nil || n.running.fleet == nil {
		return nodeupdate.Status{Error: "节点未连接目标 Hub"}
	}
	return n.running.fleet.Status()
}

// LocalInfo never advertises a remote Hub's resources to the local Hub.
func (n *Node) LocalInfo(ctx context.Context) (bool, node.Info, error) {
	n.Lock()
	defer n.Unlock()
	if n.local == nil {
		return false, node.Info{}, errors.New("没有本机节点")
	}
	if n.data.Active == "local" && n.running != nil && n.running.fleet != nil {
		v, err := n.running.fleet.Info()
		return true, v, err
	}
	return n.data.Active == "local", n.local.Info(ctx), nil
}
