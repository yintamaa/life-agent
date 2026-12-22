package api

import (
	"bytes"
	"context"
	"io"
	"net/http"
	"strconv"
	"time"

	connector "github.com/yintamaa/life-agent/pkg/channel"
	"github.com/yintamaa/life-agent/pkg/dialog"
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
	if count == 0 && (conv.Platform == connector.PlatformFeishu && (m.Type == connector.TypeVideo || m.Type == connector.TypeText && m.Text == "") || m.Type == connector.TypeImage && m.Text != "[表情]" || conv.Platform == connector.PlatformDiscord && m.Type == connector.TypeFile) {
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
	if m.Type != connector.TypeVideo {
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

// sessionImage uses the existing authenticated browser / paired-device image
// transport. Never redirect, proxy a URL, or expose a generic filesystem route.
func (s *Server) sessionImage(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "private, no-store")
	w.Header().Set("Cross-Origin-Resource-Policy", "same-origin")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	if !s.workOK(w) {
		return
	}
	if site := r.Header.Get("Sec-Fetch-Site"); !isPhone(r) && site != "" && site != "same-origin" && site != "none" {
		writeErr(w, 403, "请从工作台查看图片")
		return
	}
	seq, err := strconv.ParseInt(r.PathValue("seq"), 10, 64)
	ref := r.URL.Query().Get("ref")
	if err != nil || seq < 0 || ref == "" || len(ref) > 2048 {
		writeErr(w, 400, "无效的图片引用")
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 20*time.Second)
	defer cancel()
	select {
	case downloads <- struct{}{}:
		defer func() { <-downloads }()
	case <-ctx.Done():
		writeErr(w, 504, "图片加载超时")
		return
	}
	data, err := s.Work.SessionImage(ctx, r.PathValue("node"), r.PathValue("id"), seq, ref)
	if err != nil {
		writeErr(w, 404, dialog.ErrImage.Error())
		return
	}
	w.Header().Set("Content-Type", dialog.ImageType(data))
	w.Write(data)
}
