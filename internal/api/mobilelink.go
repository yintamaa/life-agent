package api

import (
	"encoding/base64"
	"html/template"
	"net/http"
	"strings"

	"github.com/skip2/go-qrcode"
	"github.com/yintamaa/life-agent/pkg/mobilelink"
)

var phonePage = template.Must(template.New("phone").Parse(`<!doctype html>
<html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>连接 Android · life-agent</title>
<style>body{font:16px/1.65 system-ui;background:#faf8f5;color:#352a23;margin:7vh auto;padding:0 22px;max-width:520px}a{color:#884525}input,button{font:inherit;box-sizing:border-box;padding:10px;border:1px solid #d0bfb1;border-radius:10px}input{width:100%}button{background:#834322;color:white;margin-top:10px}img{display:block;width:min(290px,100%);margin:20px auto}strong{overflow-wrap:anywhere}</style>
<a href="/#/settings">← 工作台设置</a><h1>连接 Android</h1>
<a href="https://github.com/yintamaa/life-agent/releases/latest/download/life-agent.apk">下载 Android 安装包</a> · Android 8.0 及以上
{{if .Image}}<img alt="工作台连接码" src="data:image/png;base64,{{.Image}}">
在 App 里点「扫码连接」，核对地址 <strong>{{.Origin}}</strong> 后确认。二维码只包含地址，不会授予访问权限。{{else}}
<p>请用手机能访问的 HTTPS 地址打开工作台，或在下方填写该地址。本机地址只能在这台电脑上使用。</p>{{end}}
<p>手机和电脑需要先连到允许访问工作台的网络。使用独立访问令牌时，请在 App 里手动连接。</p>
<form method="post"><label>工作台 HTTPS 地址<input name="origin" type="url" required placeholder="https://hub.example.org:8443"></label>
<button>生成连接码</button></form><p role="alert">{{.Error}}</p>
<a href="https://github.com/yintamaa/life-agent/blob/main/docs/guide.md#多端访问">如何配置手机访问</a></html>`))

func phoneConnect(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline'; img-src data:; form-action 'self'; frame-ancestors 'none'")
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	w.Header().Set("Referrer-Policy", "no-referrer")
	var model struct{ Origin, Image, Error string }
	if r.Method == http.MethodPost {
		if site := r.Header.Get("Sec-Fetch-Site"); site != "" && site != "same-origin" {
			http.Error(w, "请在工作台内生成连接码", http.StatusForbidden)
			return
		}
		if origin := r.Header.Get("Origin"); origin != "" && origin != "https://"+r.Host && origin != "http://"+r.Host {
			http.Error(w, "请在工作台内生成连接码", http.StatusForbidden)
			return
		}
		r.Body = http.MaxBytesReader(w, r.Body, 1024)
		model.Origin = strings.TrimSuffix(strings.TrimSpace(r.PostFormValue("origin")), "/")
	} else if r.TLS != nil || r.Header.Get("X-Forwarded-Proto") == "https" {
		model.Origin = "https://" + r.Host
	}
	if model.Origin != "" || r.Method == http.MethodPost {
		code, err := mobilelink.Encode(model.Origin)
		if err != nil {
			model.Error = err.Error()
		} else if png, err := qrcode.Encode(code, qrcode.Medium, 480); err == nil {
			model.Image = base64.StdEncoding.EncodeToString(png)
		} else {
			model.Error = "生成失败，请重试"
		}
	}
	_ = phonePage.Execute(w, model)
}
