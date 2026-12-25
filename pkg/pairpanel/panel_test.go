package pairpanel

import (
	"strings"
	"testing"
)

func TestPanelNavigation(t *testing.T) {
	page := string(Page(Routes{API: "/devices", NodeAPI: "/node", Desk: "/home", Settings: "/preferences", Download: "https://example.org/download", IOSGuide: "https://example.org/ios"}))
	for _, token := range []string{
		"data-api=\"/devices\"", "data-node-api=\"/node\"",
		"id=\"back\" href=\"/home\"", "href=\"#arrow\"", "返回工作台",
		"id=\"brand\" href=\"/home\"", "小刺 Moki 首页", ">小刺 Moki</span>", "id=\"settings\" href=\"/preferences\"",
		"id=\"host-tab\"", "id=\"node-tab\"", "本机接任务", "新建会话 → 工作区", "这台电脑为谁接任务", "切回本机", "添加其他电脑", "连接详情", "生成配对码",
		"href=\"https://example.org/download\"", "href=\"https://example.org/ios\"", "Android 或 iOS App", "position:sticky", "fetch(endpoint,",
	} {
		if !strings.Contains(page, token) {
			t.Errorf("missing %q", token)
		}
	}
	if strings.Contains(page, "ZgotmplZ") || strings.Contains(page, "<script src=") {
		t.Fatal("panel assets should be self-contained")
	}
}

func TestStandaloneNodeHasNoDeadLinks(t *testing.T) {
	page := string(Page(Routes{API: "/node"}))
	for _, token := range []string{"id=\"back\"", "id=\"brand\"", "id=\"settings\"", "下载 Android App", "iOS 安装指南"} {
		if strings.Contains(page, token) {
			t.Fatalf("standalone node should not link to absent host: %q", token)
		}
	}
	if !strings.Contains(page, "id=\"nearby\"") {
		t.Fatal("standalone pairing form missing")
	}
}

func TestPanelEscapesRouteAttributes(t *testing.T) {
	page := string(Page(Routes{API: "\" onchange=\"", Desk: "javascript:alert(1)"}))
	if strings.Contains(page, " onchange=\"") || strings.Contains(page, "href=\"javascript:") {
		t.Fatal("host routes must not become executable markup")
	}
}

func TestDiscoveryKeepsNetworkHelpOutsideLiveStatus(t *testing.T) {
	for _, routes := range []Routes{{API: "/node"}, {API: "/devices", NodeAPI: "/node"}} {
		page := string(Page(routes))
		if strings.Contains(page, "keepTail") || strings.Contains(page, "shareTail") || strings.Contains(page, "togglePersonal") || !strings.Contains(page, "同账号 Tailscale 设备只需在连接端确认") {
			t.Fatal("account discovery must not require a separate toggle")
		}
		before, _, ok := strings.Cut(page, `id="found"`)
		if !ok || !strings.Contains(before, "同一局域网或连上 Tailscale") || !strings.Contains(before, "Use the same LAN") {
			t.Fatal("network guidance must be visible before the first search finishes")
		}
		for _, label := range []string{"详情与备注", "Details and note", "确认连接", "我的设备", "免输码", "改用配对码", "公开名称（选填）", "请输入所选电脑的 12 位直连码。", "正在查找可加入的 Hub…", "暂未发现可加入的 Hub", "Looking for Hubs…", "No Hubs found yet"} {
			if !strings.Contains(page, label) {
				t.Errorf("missing discovery status %q", label)
			}
		}
	}
}

func TestConnectionStatusAndPhoneRelay(t *testing.T) {
	page := string(Page(Routes{API: "/devices", NodeAPI: "/node"}))
	for _, token := range []string{`id="checks"`, `id="probe"`, `id="auto" checked`, `id="legacyQr"`, `id="codeHint"`,
		`id="useDefault"`, `id="across"`, `id="copyInvite"`, `id="rawInvite"`, "此版本暂未提供默认中继",
		"启用默认中继", "生成跨网邀请", "跨网邀请包含中继地址", "请等中继在线", "手机 App 或另一台电脑", "Tailscale", "使用中", "授权失效", "上次检测"} {
		if !strings.Contains(page, token) {
			t.Errorf("missing %q", token)
		}
	}
	for _, legacy := range []string{`id="alsoPrivate" type="checkbox" checked`, "需先在下方配置公网中继", "仅用于电脑节点", "使用旧版匹配码", "更换旧版匹配码"} {
		if strings.Contains(page, legacy) {
			t.Errorf("obsolete instruction %q", legacy)
		}
	}
}
