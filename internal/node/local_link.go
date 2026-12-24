package node

import (
	"context"
	"encoding/json"
	"errors"
	"net"
	"time"

	"github.com/yintamaa/life-agent/pkg/agent"
	"github.com/yintamaa/life-agent/pkg/workspace"
)

// Local privilege comes exclusively from the supervisor's private socket.
// It is never a flag in hello, a node name, a loopback address or a token.
func NewLocalClient(n *Node, dir string, dial func(context.Context) (net.Conn, error)) (*Client, error) {
	if dial == nil {
		return nil, errors.New("缺少本机执行连接")
	}
	c, err := NewClient("local", "", n, dir)
	if err != nil {
		return nil, err
	}
	c.local = true
	if err := n.loadWorkspaces(); err != nil {
		c.Close()
		return nil, err
	}
	c.Tunnel = dial
	return c, nil
}

// LocalTurn carries the capabilities deliberately excluded from the network
// TurnReq. A remote Hub cannot supply an arbitrary delivery directory.
type LocalTurn struct {
	TurnReq
	Interactive bool
	DeliveryDir string
	Preview     bool
}

type LocalRequest struct {
	Project                         *workspace.Project `json:",omitempty"`
	TaskID, Ticket, Text            string
	Workspace, Runtime, Action, Key string
	Model, Effort, Dir              string
}

func (c *Client) handleLocal(ctx context.Context, f Frame) (any, error) {
	if !c.local {
		return nil, errors.New("仅本机 Hub 可用")
	}
	var q LocalRequest
	if err := json.Unmarshal(f.Params, &q); err != nil {
		return nil, err
	}
	switch f.Method {
	case "local_ticket":
		return c.node.InputTicket(q.TaskID), nil
	case "local_steer":
		ctx, cancel := context.WithTimeout(ctx, 5*time.Second)
		defer cancel()
		return nil, c.node.Steer(ctx, q.TaskID, q.Ticket, q.Text)
	case "local_workspace":
		if q.Project == nil {
			return nil, errors.New("请先选择工作区")
		}
		return c.node.AddWorkspace(ctx, *q.Project)
	case "local_tool":
		info, err := c.node.ChangeTool(ctx, q.Workspace, q.Runtime, q.Action, q.Key)
		if err == nil {
			c.clearLocalQuota(q.Runtime)
		}
		return info, err
	case "local_models":
		return c.node.ProjectModels(ctx, q.Runtime, q.Workspace)
	case "local_catalog":
		return c.node.Models(ctx, q.Runtime), nil
	case "local_effort":
		return c.node.SupportsCodexEffort(q.Model, q.Effort), nil
	case "local_resume_dir":
		return nil, c.node.CheckResumeDir(q.TaskID, q.Workspace, q.Dir)
	}
	return nil, errors.New("unknown local method")
}

// Previews are ephemeral. Do not store text fragments in the durable outbox.
func (c *Client) preview(id, text string) {
	if c.parent != nil {
		_ = c.parent.report(Frame{Type: "preview", TaskID: id, Event: &agent.Event{Text: text}})
		return
	}
	c.mu.Lock()
	conn := c.conn
	c.mu.Unlock()
	if conn != nil {
		_ = conn.send(Frame{Type: "preview", TaskID: id, Event: &agent.Event{Text: text}})
	}
}

// A full shutdown stops both processes. A Hub-only upgrade never calls this.
// Queue after the CLI exits and after its earlier receipts, for the next Hub.
func (c *Client) PauseLocal(ctx context.Context) error {
	if !c.local {
		return errors.New("仅本机执行器可保存重启记录")
	}
	if c.fleet != nil {
		return c.fleet.pause(ctx)
	}
	return c.node.StopForRestart(ctx, func(req TurnReq, dir string) error {
		if req.Runtime == "t3" || req.DeliveryDir != "" || dir == "" {
			return errors.New("请核对原任务状态和工作区后继续")
		}
		return c.enqueue(ctx, Frame{Type: "event", Kind: "local_restart", TaskID: req.TaskID,
			Event:    &agent.Event{Runtime: req.Runtime, Workdir: dir, Input: req.Workspace, At: time.Now()},
			ReadOnly: req.ReadOnly})
	})
}
