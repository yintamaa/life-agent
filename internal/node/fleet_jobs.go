package node

import (
	"context"
	"encoding/json"
	"errors"
	"net/rpc"
	"strings"
	"time"

	"github.com/yintamaa/life-agent/pkg/agent"
	"github.com/yintamaa/life-agent/pkg/scheduler"
)

// Each admitted turn has exactly one owner, even if its initial reply is
// lost. The assignment lasts through the terminal outbox commit.
type assignment struct {
	worker        *generation
	ticket        *scheduler.Ticket
	token, agyID  string
	agy           bool
	fork, revoked bool
	receipt       *Frame
}

func (f *Fleet) inventory() []string {
	f.jobsMu.Lock()
	defer f.jobsMu.Unlock()
	active := make([]string, 0, len(f.jobs))
	for id := range f.jobs {
		active = append(active, id)
	}
	return active
}

func (f *Fleet) checkAgy(id string) error {
	if id == "" {
		return nil
	}
	if f.acp[id] != nil {
		return errors.New("agy 会话已通过 ACP 连接")
	}
	for _, job := range f.jobs {
		if job.agyID == id {
			return errors.New("agy 会话已有任务在执行或排队")
		}
	}
	return nil
}

type ACPReservation struct {
	Session string
	Release bool
}

func (g *generation) ACP(r ACPReservation, _ *struct{}) error {
	f := g.fleet
	f.jobsMu.Lock()
	defer f.jobsMu.Unlock()
	if r.Release {
		if f.acp[r.Session] == g {
			delete(f.acp, r.Session)
		}
		return nil
	}
	if err := f.checkAgy(r.Session); err != nil {
		return err
	}
	f.acp[r.Session] = g
	return nil
}

func (f *Fleet) admit(g *generation, r TurnReq) (*assignment, bool, error) {
	f.jobsMu.Lock()
	defer f.jobsMu.Unlock()
	if !taskIDRe.MatchString(r.TaskID) {
		return nil, false, errors.New("无效任务编号")
	}
	if f.jobs[r.TaskID] != nil {
		return nil, false, errors.New("任务正在运行，等这一轮结束再继续")
	}
	job := &assignment{worker: g, token: nonce(), fork: r.ForkFrom != ""}
	if r.Runtime == "agy" {
		job.agy = true
		job.agyID = r.SessionID
		if err := f.checkAgy(job.agyID); err != nil {
			return nil, false, err
		}
	}
	pool := f.background
	if r.Main {
		pool = f.foreground
	}
	ticket, started := pool.Reserve()
	job.ticket = ticket
	f.jobs[r.TaskID] = job
	return job, started, nil
}

func (g *generation) Wait(r SlotRequest, _ *struct{}) error {
	f := g.fleet
	f.jobsMu.Lock()
	job := f.jobs[r.ID]
	f.jobsMu.Unlock()
	if job == nil || job.worker != g || job.token != r.Token {
		return context.Canceled
	}
	if err := job.ticket.Wait(context.Background()); err != nil {
		return err
	}
	f.gate.RLock()
	defer f.gate.RUnlock()
	f.jobsMu.Lock()
	defer f.jobsMu.Unlock()
	if f.jobs[r.ID] != job {
		return context.Canceled
	}
	if job.revoked {
		return errors.New("排队期间外部会话的可见范围已收窄，请重新选择来源")
	}
	return nil
}

// A queued fork cannot use a retired scanner's wider discovery scope.
func (f *Fleet) revokeForks() {
	f.jobsMu.Lock()
	defer f.jobsMu.Unlock()
	for _, job := range f.jobs {
		if job.fork {
			job.revoked = true
		}
	}
}

// Caller holds jobsMu. Release is idempotent, including when admission and
// the first terminal callback finish in the opposite order.
func (f *Fleet) release(id string, job *assignment) {
	if job == nil || f.jobs[id] != job {
		return
	}
	delete(f.jobs, id)
	for approval, p := range f.approvals {
		if p == job {
			delete(f.approvals, approval)
		}
	}
	job.ticket.Release()
}

func terminal(v Frame) bool {
	if v.Kind == "local_restart" {
		return true
	}
	if v.Event == nil || v.Event.Type != EvState {
		return false
	}
	switch v.Event.Text {
	case StateIdle, StateCancelled, StateFailed:
		return true
	}
	return false
}

func (g *generation) Report(v Frame, _ *struct{}) error {
	f := g.fleet
	switch v.Type {
	case "outside":
		// Only one scanner owns the snapshot, including during handover.
		if f.watching.Load() != g {
			return nil
		}
		return f.client.OutsideSessions(context.Background(), "", v.Outside)
	case "preview":
		if v.Event != nil && f.client.local {
			f.client.preview(v.TaskID, v.Event.Text)
		}
		return nil
	case "event":
	default:
		return errors.New("无效执行器事件")
	}
	f.jobsMu.Lock()
	defer f.jobsMu.Unlock()
	job := f.jobs[v.TaskID]
	if job == nil || job.worker != g {
		return errors.New("任务已结束或由其他执行器处理")
	}
	if v.Approval != nil {
		f.approvals[v.Approval.ID] = job
	}
	if v.Event != nil && job.agy && v.Event.Type == agent.EvSession {
		job.agyID = v.Event.SessionID
	}
	err := f.client.enqueue(context.Background(), v)
	if terminal(v) {
		if err != nil {
			job.receipt = &v
		} else {
			f.release(v.TaskID, job)
		}
	}
	return err
}

// A temporarily busy outbox must not strand a completed task, release its
// slot before the result is durable, or turn a success into a crash report.
func (f *Fleet) retryReceipts() {
	f.jobsMu.Lock()
	defer f.jobsMu.Unlock()
	for id, job := range f.jobs {
		if job.receipt != nil && f.client.enqueue(context.Background(), *job.receipt) == nil {
			f.release(id, job)
		}
	}
}

// A worker exit is not permission to replay a turn that might have already
// changed the project. Report it explicitly and free its slots.
func (f *Fleet) lost(g *generation) {
	f.jobsMu.Lock()
	defer f.jobsMu.Unlock()
	for id, job := range f.jobs {
		if job.worker != g || job.receipt != nil {
			continue
		}
		ev := agent.Event{Type: EvState, Text: StateFailed, IsError: true, Input: "执行器意外退出，请核对原会话和文件后再继续", At: time.Now()}
		if err := f.client.SessionEvent(context.Background(), id, ev); err == nil {
			f.release(id, job)
		}
	}
	for id, owner := range f.acp {
		if owner == g {
			delete(f.acp, id)
		}
	}
}

func outsideCall(r Frame) bool {
	if r.Method == "session_image" {
		var p SessionImageRequest
		return json.Unmarshal(r.Params, &p) == nil && p.Outside != ""
	}
	return strings.HasPrefix(r.Method, "outside_")
}

func (f *Fleet) route(r Frame) (*generation, error) {
	if outsideCall(r) {
		return f.watching.Load(), nil
	}
	var id, approval string
	switch r.Method {
	case "cancel":
		var p CancelParams
		if err := json.Unmarshal(r.Params, &p); err != nil {
			return nil, err
		}
		id = p.TaskID
	case "local_ticket", "local_steer":
		var p LocalRequest
		if err := json.Unmarshal(r.Params, &p); err != nil {
			return nil, err
		}
		id = p.TaskID
	case "decide":
		var p DecideParams
		if err := json.Unmarshal(r.Params, &p); err != nil {
			return nil, err
		}
		approval = p.ID
	}
	if id != "" || approval != "" {
		f.jobsMu.Lock()
		defer f.jobsMu.Unlock()
		if job := f.jobs[id]; job != nil {
			return job.worker, nil
		}
		if approval != "" {
			if job := f.approvals[approval]; job != nil {
				return job.worker, nil
			}
			return nil, ErrUnknownApproval
		}
	}
	return f.current, nil
}

func (f *Fleet) dispatch(r Frame) (any, error) {
	f.gate.RLock()
	defer f.gate.RUnlock()
	if f.closing {
		return nil, errors.New("节点正在退出")
	}
	g, err := f.route(r)
	if err != nil {
		return nil, err
	}
	if g == nil || g.exited() {
		return nil, errors.New("执行器暂不可用，请检查节点状态")
	}
	// Whitelist request fields so the public frame cannot set host-only state.
	call := ExecutorCall{Frame: Frame{Method: r.Method, Params: r.Params}}
	var job *assignment
	var req TurnReq
	if r.Method == "run_turn" {
		if err := json.Unmarshal(r.Params, &req); err != nil {
			return nil, err
		}
		job, call.Started, err = f.admit(g, req)
		if err != nil {
			return nil, err
		}
		call.Token = job.token
	}
	var response ExecutorResult
	if err := g.proc.Call("Worker.Invoke", call, &response); err != nil {
		var refused rpc.ServerError
		if job != nil && errors.As(err, &refused) {
			// A transport error is ambiguous. Retain ownership until the
			// terminal event or confirmed process exit, never replay a turn.
			f.jobsMu.Lock()
			f.release(req.TaskID, job)
			f.jobsMu.Unlock()
		}
		return nil, err
	}
	if changesProjects(r.Method) {
		f.grants.Add(1)
		// Publish before releasing the generation lock. A replacement must
		// never have its inventory overwritten by the outgoing executor.
		var info Info
		if json.Unmarshal(response.Value, &info) == nil && info.Name == f.client.node.Name() {
			f.client.publishInfo(info)
		}
	}
	return response.Value, nil
}
