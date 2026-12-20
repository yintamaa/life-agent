package node

import "errors"

// PauseForHubChange serializes the durable switch with RunTurn admission and
// outside-session control. Stale LocalLink references must not start new work.
func (n *Node) PauseForHubChange(commit func() error) error {
	if !n.outside.acting.TryLock() {
		return errors.New("正在处理会话，请稍后切换")
	}
	defer n.outside.acting.Unlock()
	n.outside.mu.Lock()
	defer n.outside.mu.Unlock()
	n.mu.Lock()
	defer n.mu.Unlock()
	if len(n.sessions) > 0 || len(n.pending) > 0 || len(n.outside.joined) > 0 || n.outside.rejoining != 0 || len(n.outside.retries) > 0 {
		return errors.New("请等待任务和审批结束，断开已接管的会话后再切换")
	}
	if err := commit(); err != nil {
		return err
	}
	n.paused = true
	return nil
}

func (n *Node) ResumeLocal() {
	n.mu.Lock()
	n.paused = false
	n.mu.Unlock()
}
