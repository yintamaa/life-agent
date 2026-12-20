package persona

import (
	"context"
	"errors"
)

// SetEffort changes one explicit scope. Never fall back from a running turn
// to a thread default, and never resend user input to change a setting.
func (call Call) SetEffort(ctx context.Context, id, turn, scope, effort string) error {
	if id == "" || effort == "" {
		return errors.New("缺少会话或思考等级")
	}
	params := map[string]string{"threadId": id, "effort": effort}
	switch scope {
	case "turn_effort":
		if turn == "" {
			return errors.New("找不到当前轮次")
		}
		params["turnId"] = turn
		var ack struct{ Status string }
		if err := call(ctx, "turn/settings/update", params, &ack); err != nil {
			return err
		}
		if ack.Status != "applied" {
			return errors.New("当前轮次没有应用更改，请刷新并确认是否仍在执行")
		}
	case "thread_effort":
		if err := call(ctx, "thread/settings/update", params, nil); err != nil {
			return err
		}
		thread, err := call.Read(ctx, id, false)
		if err != nil || thread.ReasoningEffort != effort {
			return errors.New("未确认后续轮次的思考等级，请刷新核对原窗口")
		}
	default:
		return errors.New("未知思考等级范围")
	}
	return nil
}
