package api

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"strings"
	"time"

	"github.com/yintamaa/life-agent/internal/store"
	"github.com/yintamaa/life-agent/internal/work"
	connector "github.com/yintamaa/life-agent/pkg/channel"
)

func (s *Server) registerAutomation(mux *http.ServeMux) {
	handle := func(pattern string, f func(http.ResponseWriter, *http.Request)) {
		mux.HandleFunc(pattern, func(w http.ResponseWriter, r *http.Request) {
			if s.workOK(w) {
				f(w, r)
			}
		})
	}
	packManagement := func(next http.HandlerFunc) http.HandlerFunc {
		return workbenchManagement(func(w http.ResponseWriter, r *http.Request) {
			if !directLocalRequest(r) || isPhone(r) {
				writeErr(w, 403, "请在运行服务的电脑上管理流程包")
				return
			}
			next(w, r)
		})
	}
	handle("GET /api/workflow-packs", packManagement(func(w http.ResponseWriter, r *http.Request) {
		writeJSON(w, s.Work.PackOptions())
	}))
	handle("POST /api/workflow-packs/preview", packManagement(func(w http.ResponseWriter, r *http.Request) {
		var body work.PackRequest
		if !decodeAutomation(w, r, &body) {
			return
		}
		preview, err := s.Work.PreviewPack(body)
		if err != nil {
			notFoundOr400(w, err)
			return
		}
		writeJSON(w, preview)
	}))
	handle("POST /api/workflow-packs/runs", packManagement(func(w http.ResponseWriter, r *http.Request) {
		var body work.PackRequest
		if !decodeAutomation(w, r, &body) {
			return
		}
		run, err := s.Work.StartPack(r.Context(), body, strings.TrimSpace(r.Header.Get("Idempotency-Key")))
		if err != nil {
			notFoundOr400(w, err)
			return
		}
		writeJSON(w, run)
	}))
	handle("GET /api/workflow-inbox", func(w http.ResponseWriter, r *http.Request) {
		counts, err := s.Store.WorkflowInbox(r.Context())
		if err != nil {
			notFoundOr500(w, err)
			return
		}
		writeJSON(w, counts)
	})
	handle("GET /api/message-rules", func(w http.ResponseWriter, r *http.Request) {
		rules, err := s.Store.MessageRules(r.Context())
		if err != nil {
			notFoundOr500(w, err)
			return
		}
		writeJSON(w, rules)
	})
	handle("POST /api/message-rules", func(w http.ResponseWriter, r *http.Request) {
		var body store.MessageRuleSpec
		if !decodeAutomation(w, r, &body) {
			return
		}
		rule, err := s.Store.AddMessageRule(r.Context(), body)
		if err != nil {
			notFoundOr400(w, err)
			return
		}
		writeJSON(w, rule)
	})
	handle("POST /api/message-rules/{id}/pause", func(w http.ResponseWriter, r *http.Request) {
		var body struct {
			Paused *bool `json:"paused"`
		}
		if !decodeAutomation(w, r, &body) {
			return
		}
		if body.Paused == nil {
			writeErr(w, 400, "paused required")
			return
		}
		rule, err := s.Store.SetRulePaused(r.Context(), r.PathValue("id"), *body.Paused)
		if err != nil {
			notFoundOr400(w, err)
			return
		}
		writeJSON(w, rule)
	})
	handle("DELETE /api/message-rules/{id}", func(w http.ResponseWriter, r *http.Request) {
		if err := s.Store.DeleteMessageRule(r.Context(), r.PathValue("id")); err != nil {
			notFoundOr500(w, err)
			return
		}
		w.WriteHeader(http.StatusNoContent)
	})
	handle("POST /api/workflow-runs/{id}/reply", s.workflowReply)
	handle("GET /api/templates", func(w http.ResponseWriter, r *http.Request) {
		templates, err := s.Store.TemplateViews(r.Context())
		if err != nil {
			notFoundOr500(w, err)
			return
		}
		writeJSON(w, templates)
	})
	save := func(w http.ResponseWriter, r *http.Request) {
		var spec store.TemplateSpec
		if !decodeAutomation(w, r, &spec) {
			return
		}
		t, err := s.Work.SaveTemplate(r.Context(), r.PathValue("id"), spec)
		if err != nil {
			notFoundOr400(w, err)
			return
		}
		writeJSON(w, t)
	}
	handle("POST /api/templates", save)
	handle("PUT /api/templates/{id}", save)
	handle("DELETE /api/templates/{id}", func(w http.ResponseWriter, r *http.Request) {
		if err := s.Work.DeleteTemplate(r.Context(), r.PathValue("id")); err != nil {
			notFoundOr400(w, err)
			return
		}
		w.WriteHeader(http.StatusNoContent)
	})
	handle("POST /api/templates/{id}/reset-session", func(w http.ResponseWriter, r *http.Request) {
		var body struct {
			TaskID string `json:"task_id"`
		}
		if !decodeAutomation(w, r, &body) {
			return
		}
		t, err := s.Work.ResetResident(r.Context(), r.PathValue("id"), body.TaskID)
		if err != nil {
			notFoundOr400(w, err)
			return
		}
		writeJSON(w, t)
	})
	handle("POST /api/templates/{id}/schedule", func(w http.ResponseWriter, r *http.Request) {
		var body struct {
			Paused *bool `json:"paused"`
		}
		if !decodeAutomation(w, r, &body) {
			return
		}
		if body.Paused == nil {
			writeErr(w, 400, "paused required")
			return
		}
		t, err := s.Work.SetSchedulePaused(r.Context(), r.PathValue("id"), *body.Paused)
		if err != nil {
			notFoundOr400(w, err)
			return
		}
		writeJSON(w, t)
	})
	handle("GET /api/workflow-runs", func(w http.ResponseWriter, r *http.Request) {
		q := r.URL.Query()
		runs, err := s.Store.FilterWorkflowHistory(r.Context(), store.WorkflowFilter{
			Conversation: q.Get("conversation_id"), Template: q.Get("template_id"), Include: q.Get("include"),
		})
		if err != nil {
			notFoundOr500(w, err)
			return
		}
		writeJSON(w, runs)
	})
	handle("GET /api/workflow-runs/{id}", func(w http.ResponseWriter, r *http.Request) {
		run, err := s.Store.WorkflowRun(r.Context(), r.PathValue("id"))
		if err != nil {
			notFoundOr500(w, err)
			return
		}
		writeJSON(w, run)
	})
	handle("POST /api/templates/{id}/runs", func(w http.ResponseWriter, r *http.Request) {
		var body struct {
			Instruction    string `json:"instruction"`
			ConversationID string `json:"conversation_id"`
		}
		if !decodeAutomation(w, r, &body) {
			return
		}
		run, err := s.Work.StartWorkflow(r.Context(), r.PathValue("id"), body.Instruction, body.ConversationID, strings.TrimSpace(r.Header.Get("Idempotency-Key")))
		if err != nil {
			notFoundOr400(w, err)
			return
		}
		writeJSON(w, run)
	})
	handle("POST /api/workflow-runs/{id}/{action}", func(w http.ResponseWriter, r *http.Request) {
		if strings.HasPrefix(r.PathValue("id"), "wp_") && (isPhone(r) || !directLocalRequest(r) || r.Header.Get("X-Lifeagent-Admin") != "1") {
			writeErr(w, 403, "请在运行服务的电脑上操作流程包")
			return
		}
		var body struct {
			Revision int `json:"revision"`
		}
		if !decodeAutomation(w, r, &body) {
			return
		}
		run, err := s.Work.WorkflowAction(r.Context(), r.PathValue("id"), r.PathValue("action"), body.Revision)
		if err != nil {
			notFoundOr400(w, err)
			return
		}
		writeJSON(w, run)
	})
}

func decodeAutomation(w http.ResponseWriter, r *http.Request, dst any) bool {
	dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, 128<<10))
	dec.DisallowUnknownFields()
	if dec.Decode(dst) != nil || dec.Decode(new(any)) != io.EOF {
		writeErr(w, 400, "请求格式无效")
		return false
	}
	return true
}

// The client can edit text, never the destination. Check the same live
// connector permissions as the conversation composer before reserving a send.
func (s *Server) workflowReply(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Revision int    `json:"revision"`
		Text     string `json:"text"`
	}
	if !decodeAutomation(w, r, &body) {
		return
	}
	ctx := r.Context()
	run, err := s.Store.WorkflowRun(ctx, r.PathValue("id"))
	if err != nil {
		notFoundOr500(w, err)
		return
	}
	conv, err := s.Store.GetConversation(ctx, run.ConversationID)
	if err != nil {
		notFoundOr500(w, err)
		return
	}
	snd, ok := s.Connectors[conv.Source].(connector.Sender)
	if !ok || !s.canSendTo(conv) {
		writeErr(w, 501, connector.ErrSendUnsupported.Error())
		return
	}
	send := snd.Send
	var replyID string
	if replier, ok := snd.(connector.Replier); ok && run.Trigger != nil {
		target, err := s.Store.MessageTarget(ctx, conv, run.Trigger.MessageID)
		if err != nil {
			notFoundOr500(w, err)
			return
		}
		replyID = target.ID
		send = func(sendCtx context.Context, chat, text string) error {
			return replier.Reply(sendCtx, chat, target.ID, text)
		}
	}
	run, err = s.Work.BeginWorkflowReply(ctx, run.ID, body.Revision, conv.ID, body.Text)
	if err != nil {
		notFoundOr400(w, err)
		return
	}
	sendCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 30*time.Second)
	defer cancel()
	var sendErr error
	if keyed, ok := snd.(connector.KeyedSender); ok {
		sendErr = keyed.SendOnce(sendCtx, conv.NativeID, replyID, run.Reply, "workflow/"+run.ID)
	} else {
		sendErr = send(sendCtx, conv.NativeID, run.Reply)
	}
	result, err := s.Work.FinishWorkflowReply(context.WithoutCancel(ctx), run.ID, sendErr)
	if err != nil {
		notFoundOr500(w, err)
		return
	}
	if sendErr != nil {
		writeErr(w, http.StatusBadGateway, result.Error)
		return
	}
	writeJSON(w, result)
}
