package work

import (
	"context"
	"errors"
	"regexp"
	"strings"

	"github.com/yintamaa/life-agent/internal/store"
)

var replyBlock = regexp.MustCompile("(?ms)^```reply[ \\t]*\\r?\\n(.*?)^```[ \\t]*\\r?$")

func replyDraft(result string) string {
	matches := replyBlock.FindAllStringSubmatch(result, 2)
	if len(matches) != 1 || len(matches[0][1]) > 32<<10 {
		return ""
	}
	return strings.TrimSpace(matches[0][1])
}

// Reserve the only send before releasing the lock for network I/O. Neither
// retries from another tab nor restart recovery may issue a second send.
func (m *Manager) BeginWorkflowReply(ctx context.Context, id string, revision int, conversation, text string) (store.WorkflowRun, error) {
	m.automationMu.Lock()
	defer m.automationMu.Unlock()
	r, err := m.store.WorkflowRun(ctx, id)
	if err != nil {
		return r, err
	}
	if r.State != store.RunDraft || revision != r.Revision || conversation == "" || conversation != r.ConversationID {
		return r, errors.New("回复状态已变化，请刷新后核对原会话")
	}
	text = strings.TrimSpace(text)
	if text == "" || len(text) > 32<<10 {
		return r, errors.New("回复不能为空或超过 32 KiB")
	}
	r.State, r.Reply = store.RunSending, text
	err = m.store.SaveRun(ctx, &r)
	return r, err
}

func (m *Manager) FinishWorkflowReply(ctx context.Context, id string, sendErr error) (store.WorkflowRun, error) {
	m.automationMu.Lock()
	defer m.automationMu.Unlock()
	r, err := m.store.WorkflowRun(ctx, id)
	if err != nil {
		return r, err
	}
	if r.State != store.RunSending {
		return r, errors.New("此回复已处理")
	}
	r.State = store.RunSent
	if sendErr != nil {
		r.State = store.RunUncertain
		r.Error = "无法确认发送结果，请先到原会话核实。系统不会自动重发。"
	}
	err = m.store.SaveRun(ctx, &r)
	return r, err
}

// Called before HTTP requests are accepted, including on a hub without a local node.
func (m *Manager) RecoverWorkflowReplies(ctx context.Context) error {
	pending, err := m.store.SendingWorkflowIDs(ctx)
	if err != nil {
		return err
	}
	for _, id := range pending {
		if _, err := m.FinishWorkflowReply(ctx, id, errors.New("hub restarted")); err != nil {
			return err
		}
	}
	return nil
}
