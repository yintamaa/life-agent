package api

import (
	"context"
	"net/http"
	"strconv"
	"time"

	"github.com/yintamaa/life-agent/internal/connector"
	"github.com/yintamaa/life-agent/internal/model"
)

var downloads = make(chan struct{}, 4)

func (s *Server) image(w http.ResponseWriter, r *http.Request) {
	ctx, cancel := context.WithTimeout(r.Context(), 30*time.Second)
	defer cancel()
	conv, err := s.Store.GetConversation(ctx, r.PathValue("id"))
	if err != nil {
		notFoundOr500(w, err)
		return
	}
	src, ok := s.Connectors[conv.Source].(connector.ImageSource)
	if !ok {
		writeErr(w, 404, "该来源没有图片")
		return
	}
	m, err := s.Store.MessageTarget(ctx, conv, r.PathValue("message"))
	if err != nil {
		notFoundOr500(w, err)
		return
	}
	i, err := strconv.Atoi(r.PathValue("index"))
	count := m.ImageCount
	// Older archives have no resource metadata.
	if count == 0 && (m.Type == model.TypeImage && m.Text != "[表情]" || conv.Platform == model.PlatformDiscord && m.Type == model.TypeFile) {
		count = 1
	}
	if err != nil || i < 0 || i >= count {
		writeErr(w, 404, "没有这张图片")
		return
	}
	select {
	case downloads <- struct{}{}:
		defer func() { <-downloads }()
	case <-ctx.Done():
		writeErr(w, 504, "图片加载超时")
		return
	}
	b, err := src.Image(ctx, conv.NativeID, m, i)
	if err != nil || len(b) > connector.MaxImageBytes {
		writeErr(w, 502, "无法读取图片，请检查登录状态和消息权限")
		return
	}
	typ := http.DetectContentType(b)
	switch typ {
	case "image/png", "image/jpeg", "image/webp", "image/gif":
	default:
		writeErr(w, 415, "不支持的图片格式")
		return
	}
	w.Header().Set("Content-Type", typ)
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("Cache-Control", "private, max-age=300")
	w.Write(b)
}
