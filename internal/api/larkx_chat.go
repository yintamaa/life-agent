package api

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/yintamaa/life-agent/internal/extension"
	model "github.com/yintamaa/life-agent/pkg/channel"
)

func (s *Server) history(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	conv, err := s.Store.ConversationDetail(ctx, r.PathValue("id"))
	if err != nil {
		notFoundOr500(w, err)
		return
	}
	var body struct {
		Before int64 `json:"before"`
	}
	if json.NewDecoder(http.MaxBytesReader(w, r.Body, 4096)).Decode(&body) != nil || body.Before < 0 {
		writeErr(w, 400, "无效的历史消息位置")
		return
	}
	ext, ok := s.Connectors[conv.Source].(*extension.Archive)
	if !ok || conv.Source != extension.LarkxSource {
		writeErr(w, 501, extension.ErrNoHistory.Error())
		return
	}
	page, err := ext.History(ctx, conv.Conversation, body.Before)
	if errors.Is(err, extension.ErrNoHistory) {
		writeErr(w, 501, err.Error())
		return
	}
	if err != nil {
		writeErr(w, 502, "飞书历史消息读取失败，请重试")
		return
	}
	if err = s.Store.CacheHistory(ctx, page.Messages); err != nil {
		writeErr(w, 500, "历史消息保存失败，请重试")
		return
	}
	writeJSON(w, page)
}

func (s *Server) readReceipt(w http.ResponseWriter, r *http.Request) {
	conv, err := s.Store.ConversationDetail(r.Context(), r.PathValue("id"))
	if err != nil {
		notFoundOr500(w, err)
		return
	}
	ext, ok := s.Connectors[conv.Source].(*extension.Archive)
	if !ok || conv.Source != extension.LarkxSource || !s.manualSend(conv.Source, r) {
		writeErr(w, 403, "仅本机飞书会话可同步已读")
		return
	}
	var body struct {
		MessageID   string `json:"message_id"`
		Fingerprint string `json:"fingerprint"`
	}
	op := strings.TrimSpace(r.Header.Get("Idempotency-Key"))
	if json.NewDecoder(http.MaxBytesReader(w, r.Body, 4096)).Decode(&body) != nil || op == "" || len(op) > 256 || body.MessageID == "" || body.Fingerprint == "" {
		writeErr(w, 400, "缺少已读消息或账号信息")
		return
	}
	target, err := s.Store.MessageTarget(r.Context(), conv.Conversation, body.MessageID)
	if err != nil || target.IsSelf || target.Type == model.TypeSystem {
		writeErr(w, 400, "无法确认飞书来信")
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 10*time.Second)
	defer cancel()
	if err := ext.MarkRead(ctx, conv.NativeID, target.ID, body.Fingerprint, op); err != nil {
		writeErr(w, 502, err.Error())
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (s *Server) reaction(w http.ResponseWriter, r *http.Request) {
	conv, err := s.Store.ConversationDetail(r.Context(), r.PathValue("id"))
	if err != nil {
		notFoundOr500(w, err)
		return
	}
	ext, ok := s.Connectors[conv.Source].(*extension.Archive)
	if !ok || conv.Source != extension.LarkxSource || !s.manualSend(conv.Source, r) {
		writeErr(w, 403, "当前会话无法回应")
		return
	}
	var body struct {
		MessageID   string `json:"message_id"`
		Key         string `json:"key"`
		Active      *bool  `json:"active"`
		Fingerprint string `json:"fingerprint"`
	}
	op := strings.TrimSpace(r.Header.Get("Idempotency-Key"))
	if json.NewDecoder(http.MaxBytesReader(w, r.Body, 4096)).Decode(&body) != nil || op == "" || len(op) > 256 || body.Active == nil || body.Fingerprint == "" || body.Key == "" {
		writeErr(w, 400, "请指定消息、表情和操作")
		return
	}
	target, err := s.Store.MessageTarget(r.Context(), conv.Conversation, body.MessageID)
	if err != nil {
		notFoundOr500(w, err)
		return
	}
	if target.Type == model.TypeSystem {
		writeErr(w, 400, "无法回应系统消息")
		return
	}
	ctx, cancel := context.WithTimeout(context.WithoutCancel(r.Context()), 30*time.Second)
	defer cancel()
	if err = ext.React(ctx, conv.NativeID, target.ID, body.Key, *body.Active, body.Fingerprint, op); err != nil {
		writeErr(w, 502, err.Error())
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (s *Server) sendAttachment(w http.ResponseWriter, r *http.Request) {
	conv, err := s.Store.ConversationDetail(r.Context(), r.PathValue("id"))
	if err != nil {
		notFoundOr500(w, err)
		return
	}
	ext, ok := s.Connectors[conv.Source].(*extension.Archive)
	if !ok || !s.manualSend(conv.Source, r) || !ext.CanAttach() {
		writeErr(w, 403, "当前会话无法发送附件")
		return
	}
	name, kind := r.URL.Query().Get("name"), r.URL.Query().Get("kind")
	op, fp := r.Header.Get("Idempotency-Key"), r.Header.Get("X-Lifeagent-Fingerprint")
	if len(name) > 255 || strings.TrimSpace(name) == "" || name == "." || name == ".." || !utf8.ValidString(name) || strings.ContainsAny(name, "/\\\r\n\x00") || op == "" || len(op) > 256 || fp == "" || (kind != "image" && kind != "file") {
		writeErr(w, 400, "请检查附件名称、类型和发送账号")
		return
	}
	limit := int64(30 << 20)
	if kind == "image" {
		limit = 10 << 20
	}
	data, err := io.ReadAll(http.MaxBytesReader(w, r.Body, limit))
	if err != nil || len(data) == 0 {
		writeErr(w, 413, "文件为空或超过大小限制")
		return
	}
	if kind == "image" {
		switch http.DetectContentType(data) {
		case "image/png", "image/jpeg", "image/gif", "image/webp", "image/bmp":
		default:
			writeErr(w, 400, "请使用 PNG、JPEG、GIF、WebP 或 BMP 图片")
			return
		}
	}
	ctx, cancel := context.WithTimeout(context.WithoutCancel(r.Context()), 90*time.Second)
	defer cancel()
	if err := ext.SendAttachment(ctx, conv.NativeID, kind, name, op, fp, data); err != nil {
		writeErr(w, 502, err.Error())
		return
	}
	w.WriteHeader(204)
}
