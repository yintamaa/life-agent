package node

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"image"
	_ "image/jpeg"
	_ "image/png"
	"sort"
	"strings"
	"time"
)

// Only the open panel requests transient text. Do not broadcast it, or
// have every token trigger a process scan or a write to the hub database.
type NativeQuery struct {
	Effort bool   `json:"effort,omitempty"`
	ID     string `json:"id"`
	Lease  string `json:"lease"`
	Skills bool   `json:"skills"`
}
type NativeView struct {
	Reasoning        *ThreadEffort `json:"reasoning,omitempty"`
	SettingsRevision uint64        `json:"settings_revision,omitempty"`
	Turn             string        `json:"turn,omitempty"`
	Item             string        `json:"item,omitempty"`
	Text             string        `json:"text,omitempty"`
	Tool             string        `json:"tool,omitempty"`
	Failure          string        `json:"failure,omitempty"`
	Revision         uint64        `json:"revision"`
	Queued           int           `json:"queued,omitempty"`
	Skills           []NativeSkill `json:"skills,omitempty"`
}
type NativeSkill struct {
	ID    string `json:"id"`
	Name  string `json:"name"`
	Scope string `json:"scope"`
	path  string
}

type nativeState struct {
	NativeView
	appliedTurn, appliedEffort string
	started                    time.Time
	ended                      string
	toolID                     string
	queueRevision, checked     uint64
}

func (c *codexClient) event(m rpcMessage) {
	var p struct {
		ThreadID, TurnID, ItemID, Delta string
		Turn                            struct {
			ID        string
			StartedAt int64
		}
		Item struct{ ID, Type, Tool string }
	}
	switch m.Method {
	case "thread/settings/updated", "turn/started", "turn/completed", "item/agentMessage/delta", "item/started", "item/completed", "thread/queue/changed", "thread/closed":
	default:
		return
	}
	if json.Unmarshal(m.Params, &p) != nil || p.ThreadID != c.id {
		return
	}
	j := c.join
	j.mu.Lock()
	defer j.mu.Unlock()
	v := &j.native
	switch m.Method {
	case "thread/settings/updated":
		v.SettingsRevision++
	case "thread/closed":
		j.closed = true
		j.wake()
	case "thread/queue/changed":
		v.queueRevision++
	case "turn/started", "turn/completed":
		if p.Turn.ID == "" {
			return
		}
		if m.Method == "turn/started" {
			v.Turn = p.Turn.ID
			v.started = time.Now().UTC()
			if p.Turn.StartedAt > 0 {
				v.started = time.Unix(p.Turn.StartedAt, 0).UTC()
			}
		} else {
			if v.Turn != "" && v.Turn != p.Turn.ID {
				return
			}
			v.ended = p.Turn.ID
			v.Turn = ""
			v.started = time.Time{}
			clear(j.pending)
		}
		if v.appliedTurn != v.Turn {
			v.appliedTurn, v.appliedEffort = "", ""
		}
		v.Item, v.Text, v.Tool, v.toolID = "", "", "", ""
		v.Revision++
		j.wake()
	default:
		if p.TurnID == "" || p.TurnID == v.ended || v.Turn != "" && p.TurnID != v.Turn {
			return
		}
		// A client joining mid-turn may first observe an item.
		if v.Turn == "" {
			v.Turn = p.TurnID
			j.wake()
		}
		switch m.Method {
		case "item/agentMessage/delta":
			if p.ItemID == "" {
				return
			}
			if v.Item != p.ItemID {
				v.Item = p.ItemID
				v.Text = ""
			}
			if len(v.Text)+len(p.Delta) <= 64<<10 {
				v.Text += p.Delta
			}
		case "item/started":
			switch p.Item.Type {
			case "agentMessage":
				v.Item = p.Item.ID
				v.Text = ""
			case "commandExecution", "fileChange", "mcpToolCall", "dynamicToolCall", "webSearch", "collabAgentToolCall":
				v.toolID = p.Item.ID
				v.Tool = map[string]string{"commandExecution": "执行命令", "fileChange": "修改文件", "mcpToolCall": "调用 MCP", "dynamicToolCall": "调用工具", "webSearch": "搜索网页", "collabAgentToolCall": "协作任务"}[p.Item.Type]
				if p.Item.Tool != "" {
					v.Tool += " · " + clipText(p.Item.Tool, 80)
				}
			}
		case "item/completed":
			// Completed items belong to the durable transcript and its own cursor.
			if p.Item.ID == v.Item {
				v.Item, v.Text = "", ""
			}
			if p.Item.ID == v.toolID {
				v.toolID, v.Tool = "", ""
			}
			v.Revision++
		}
	}
}

func (n *Node) NativeView(ctx context.Context, q NativeQuery) (NativeView, error) {
	s := &n.outside
	s.mu.Lock()
	j := s.joined[q.ID]
	s.mu.Unlock()
	if !s.control || j == nil || (j.cx == nil && (j.agy == nil || q.Skills || q.Effort)) || q.Lease == "" || j.lease != q.Lease {
		return NativeView{}, errors.New("连接已失效")
	}
	ctx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	if q.Effort {
		reasoning, err := j.cx.effort(ctx)
		return NativeView{Reasoning: reasoning}, err
	}
	if q.Skills {
		list, err := j.cx.skills(ctx)
		return NativeView{Skills: list}, err
	}
	j.mu.Lock()
	select {
	case <-j.done:
		j.mu.Unlock()
		return NativeView{}, errors.New("原会话已断开")
	default:
	}
	v := &j.native
	if j.cx != nil && v.checked != v.queueRevision {
		v.checked = v.queueRevision
		rev := v.checked
		j.mu.Unlock()
		var page struct{ Data []struct{ ID string } }
		err := j.cx.call(ctx, "thread/queue/list", map[string]any{"threadId": j.cx.id, "limit": 100}, &page)
		j.mu.Lock()
		if rev == v.queueRevision {
			v.Queued = len(page.Data)
			if err != nil && ctx.Err() != nil {
				v.checked = 0
			}
		}
	}
	view := v.NativeView
	j.mu.Unlock()
	return view, nil
}

// Give the browser opaque choices. Resolve the selection again against
// enabled skills for the thread cwd, never accept arbitrary file paths.
func (c *codexClient) skills(ctx context.Context) ([]NativeSkill, error) {
	if c.cwd == "" {
		return nil, errors.New("无法确定原会话工作目录")
	}
	var resp struct {
		Data []struct {
			Cwd    string
			Skills []struct {
				Name, Path, Scope string
				Enabled           bool
			}
		}
	}
	if err := c.call(ctx, "skills/list", map[string]any{"cwds": []string{c.cwd}}, &resp); err != nil {
		return nil, err
	}
	var out []NativeSkill
	for _, entry := range resp.Data {
		if entry.Cwd != c.cwd {
			continue
		}
		for _, s := range entry.Skills {
			if !s.Enabled || s.Name == "" || s.Path == "" {
				continue
			}
			id := fmt.Sprintf("%x", sha256.Sum256([]byte(s.Name+"\x00"+s.Path)))
			out = append(out, NativeSkill{ID: id, Name: s.Name, Scope: s.Scope, path: s.Path})
		}
	}
	sort.Slice(out, func(i, k int) bool { return out[i].Name < out[k].Name })
	return out, nil
}

func (c *codexClient) input(ctx context.Context, r ControlRequest) ([]any, error) {
	var input []any
	if strings.TrimSpace(r.Text) != "" {
		input = append(input, map[string]any{"type": "text", "text": r.Text, "text_elements": []any{}})
	}
	if err := validateImages(r.Images); err != nil {
		return nil, err
	}
	for _, url := range r.Images {
		input = append(input, map[string]string{"type": "image", "url": url})
	}
	if r.Skill != "" {
		list, err := c.skills(ctx)
		if err != nil {
			return nil, err
		}
		for _, s := range list {
			if s.ID == r.Skill {
				return append(input, map[string]string{"type": "skill", "name": s.Name, "path": s.path}), nil
			}
		}
		return nil, errors.New("该技能已不可用，请重新选择")
	}
	return input, nil
}

func validateImages(images []string) error {
	if len(images) > 4 {
		return errors.New("最多添加 4 张图片")
	}
	total := 0
	for _, url := range images {
		head, data, _ := strings.Cut(url, ",")
		if head != "data:image/png;base64" && head != "data:image/jpeg;base64" {
			return errors.New("仅接受 PNG 或 JPEG 图片")
		}
		b, err := base64.StdEncoding.DecodeString(data)
		total += len(b)
		if err != nil || total > 4<<20 {
			return errors.New("图片无效或总大小超过 4 MiB")
		}
		cfg, kind, err := image.DecodeConfig(bytes.NewReader(b))
		if err != nil || head != "data:image/"+kind+";base64" || cfg.Width < 1 || cfg.Height < 1 || int64(cfg.Width)*int64(cfg.Height) > 24000000 {
			return errors.New("图片格式无效或超过 2400 万像素")
		}
	}
	return nil
}
