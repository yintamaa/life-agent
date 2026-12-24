package node

import (
	"context"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	"github.com/yintamaa/life-agent/internal/node/agyacp"
)

const agyChannel = "agy-acp"

func (s *outsideScanner) agyAllowed(cwd string) bool {
	want := s.agyACP[cwd]
	if want == "" {
		return false
	}
	real, err := filepath.EvalSymlinks(cwd)
	if err != nil || real != want {
		return false
	}
	fi, err := os.Stat(real)
	return err == nil && fi.IsDir()
}

// A terminal holds presence; an independent ACP worker may hold only the DB.
// Reject every holder except the specific process started for this lease.
func (s *outsideScanner) checkAgyWriter(ctx context.Context, id string, own int) error {
	conflict := errors.New("无法确认 agy 独占原会话，请检查其他窗口")
	db := filepath.Join(s.agyDir, "conversations", id+".db")
	if fi, err := os.Lstat(db); err != nil || !fi.Mode().IsRegular() {
		return conflict
	}
	args := []string{"-t", "--", db}
	path := filepath.Join(s.agyDir, "presence", id+".lock")
	if fi, err := os.Lstat(path); err == nil {
		if !fi.Mode().IsRegular() {
			return conflict
		}
		args = append(args, path)
	} else if !os.IsNotExist(err) {
		return conflict
	}
	ctx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	data, err := exec.CommandContext(ctx, systemTool("lsof"), args...).Output()
	var exit *exec.ExitError
	if err != nil && (!errors.As(err, &exit) || exit.ExitCode() != 1 || len(exit.Stderr) != 0 || ctx.Err() != nil) {
		return conflict
	}
	for _, raw := range strings.Fields(string(data)) {
		pid, err := strconv.Atoi(raw)
		if err != nil || pid <= 0 || pid != own {
			return conflict
		}
	}
	return nil
}

func (n *Node) connectAgy(ctx context.Context, o OutsideSession) (*joinedSession, error) {
	s := &n.outside
	if o.State != OutsideStopped || !s.agyAllowed(o.Cwd) {
		return nil, errors.New("agy 会话正在使用或目录未授权")
	}
	// Share a reservation with queued and running headless turns.
	n.mu.Lock()
	for _, task := range n.sessions {
		if task.agyID == o.SessionID {
			n.mu.Unlock()
			return nil, errors.New("agy 会话已有任务在执行或排队")
		}
	}
	if n.agyConnected[o.SessionID] {
		n.mu.Unlock()
		return nil, errors.New("agy 连接尚未退出，请稍后重试")
	}
	if n.agyConnected == nil {
		n.agyConnected = map[string]bool{}
	}
	n.agyConnected[o.SessionID] = true
	n.mu.Unlock()
	clearLocal := func() { n.mu.Lock(); delete(n.agyConnected, o.SessionID); n.mu.Unlock(); s.notify() }
	release := clearLocal
	if c, ok := n.hub.(*Client); ok && c.parent != nil {
		reservation := ACPReservation{Session: o.SessionID}
		if err := c.parent.Call("Host.ACP", reservation, &struct{}{}); err != nil {
			clearLocal()
			return nil, err
		}
		release = func() {
			reservation.Release = true
			_ = c.parent.Call("Host.ACP", reservation, &struct{}{})
			clearLocal()
		}
	}
	if err := s.validateAgyResume(ctx, o.SessionID, o.Cwd); err != nil {
		release()
		return nil, err
	}
	j := &joinedSession{channel: agyChannel, lease: nonce(), agyCwd: o.Cwd, wake: s.notify, pending: map[string]waitingPrompt{}}
	client, err := agyacp.Start(ctx, expandHome(n.cfg.Agy.Path), s.agyDir, o.Cwd, o.SessionID, j.agyEvent)
	if err != nil {
		release()
		return nil, err
	}
	go func() { <-client.Done(); release() }()
	if err := s.checkAgyWriter(ctx, o.SessionID, client.PID); err != nil {
		client.Close()
		return nil, err
	}
	j.agy, j.stop, j.done = client, client.Close, client.Done()
	return j, nil
}

func (j *joinedSession) agyEvent(e agyacp.Event) {
	j.mu.Lock()
	defer j.mu.Unlock()
	v := &j.native
	switch e.Type {
	case "start":
		*v = nativeState{NativeView: NativeView{Turn: e.Turn, Item: e.Turn, Revision: v.Revision + 1}, started: time.Now().UTC()}
	case "text":
		if len(v.Text)+len(e.Text) <= 64<<10 {
			v.Text += e.Text
		}
		return
	case "tool":
		v.Tool = clipText(e.Text, 100)
		return
	case "permission":
		p := OutsidePrompt{ID: e.Request, Title: e.Title, Detail: e.Text}
		for _, q := range e.Questions {
			p.Questions = append(p.Questions, OutsideQuestion{ID: q.ID, Question: q.Question, Multi: q.Multi, Options: q.Options})
		}
		j.pending[e.Request] = waitingPrompt{OutsidePrompt: p}
	case "resolved":
		delete(j.pending, e.Request)
	case "end":
		// Retain the last start timestamp so an older idle tab cannot send
		// after an intervening turn completes.
		v.Turn, v.Tool = "", ""
		v.Revision++
		if strings.TrimSpace(v.Text) == "⚠ Verification Required" {
			v.Failure = "请先在本机 agy 中完成账号验证，再重新发送。"
		} else if e.Failed {
			v.Failure = "agy 未正常完成这一轮，请检查 CLI 登录和原会话。"
		}
		clear(j.pending)
	default:
		return
	}
	j.wake()
}

func (s *outsideScanner) actAgy(ctx context.Context, j *joinedSession, o OutsideSession, r ControlRequest) error {
	if r.TurnID != o.Control.TurnID || r.Skill != "" {
		return errors.New("agy 轮次已变化或操作不支持")
	}
	switch r.Action {
	case "interrupt":
	case "allow", "deny", "answer":
		found := false
		for _, p := range o.Control.Pending {
			if r.Request == p.ID {
				if (r.Action == "allow" && len(p.Questions) > 0) || (r.Action == "answer" && len(p.Questions) == 0) {
					return errors.New("提问和审批不能互相代替")
				}
				if r.Action == "answer" {
					for _, q := range p.Questions {
						if strings.TrimSpace(r.Answers[q.ID]) == "" || len(r.Answers[q.ID]) > 4096 {
							return errors.New("请逐项回答，每项最多 4 KiB")
						}
					}
				}
				found = true
			}
		}
		if !found {
			return errors.New("审批已过期")
		}
	case "send":
		if o.State == OutsideNeeds {
			return errors.New("请先处理等待中的确认")
		}
		if (strings.TrimSpace(r.Text) == "" && len(r.Images) == 0) || len(r.Text) > 64<<10 {
			return errors.New("消息为空或超过 64 KiB")
		}
		if err := validateImages(r.Images); err != nil {
			return err
		}
	default:
		return errors.New("agy 不支持该操作")
	}
	if r.Action == "allow" || r.Action == "send" || r.Action == "answer" {
		if o.Cwd != j.agyCwd || !s.agyAllowed(o.Cwd) {
			return errors.New("agy 原工作目录已变化")
		}
		if err := s.checkAgyWriter(ctx, o.SessionID, j.agy.PID); err != nil {
			return err
		}
	}
	return j.agy.Act(ctx, agyacp.Command{Action: r.Action, Turn: r.TurnID, Request: r.Request, Answers: r.Answers, Text: r.Text, Images: r.Images})
}
