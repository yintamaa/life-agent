package api

import (
	"bytes"
	"context"
	"io"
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
	if m := s.Controls[conv.Source]; m != nil && !m.Running() {
		writeErr(w, 409, "该来源已暂停")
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
	if count == 0 && (conv.Platform == model.PlatformFeishu && (m.Type == model.TypeVideo || m.Type == model.TypeText && m.Text == "") || m.Type == model.TypeImage && m.Text != "[表情]" || conv.Platform == model.PlatformDiscord && m.Type == model.TypeFile) {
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

func (s *Server) video(w http.ResponseWriter, r *http.Request) {
	ctx, cancel := context.WithTimeout(r.Context(), 2*time.Minute)
	defer cancel()
	conv, err := s.Store.GetConversation(ctx, r.PathValue("id"))
	if err != nil {
		notFoundOr500(w, err)
		return
	}
	if m := s.Controls[conv.Source]; m != nil && !m.Running() {
		writeErr(w, 409, "该来源已暂停")
		return
	}
	src, ok := s.Connectors[conv.Source].(connector.VideoSource)
	if !ok {
		writeErr(w, 404, "视频来源未连接")
		return
	}
	m, err := s.Store.MessageTarget(ctx, conv, r.PathValue("message"))
	if err != nil {
		notFoundOr500(w, err)
		return
	}
	if m.Type != model.TypeVideo {
		writeErr(w, 404, "没有这段视频")
		return
	}
	select {
	case downloads <- struct{}{}:
		defer func() { <-downloads }()
	case <-ctx.Done():
		writeErr(w, 504, "视频加载超时")
		return
	}
	file, err := src.Video(ctx, conv.NativeID, m)
	if err != nil {
		writeErr(w, 502, "视频不可用，请检查飞书登录和原消息权限")
		return
	}
	defer file.Close()
	var header [512]byte
	n, _ := io.ReadFull(file, header[:])
	typ := http.DetectContentType(header[:n])
	// Feishu also returns QuickTime MOV files with H.264 video.
	if n >= 12 && bytes.Equal(header[4:12], []byte("ftypqt  ")) {
		typ = "video/quicktime"
	}
	if typ != "video/mp4" && typ != "video/quicktime" && typ != "video/webm" {
		writeErr(w, 415, "暂不支持该视频格式")
		return
	}
	if _, err = file.Seek(0, io.SeekStart); err != nil {
		writeErr(w, 502, "读取视频失败")
		return
	}
	w.Header().Set("Content-Type", typ)
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("Cache-Control", "private, max-age=300")
	http.ServeContent(w, r, "", time.Time{}, file)
}
