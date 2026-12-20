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
		"id=\"brand\" href=\"/home\"", "id=\"settings\" href=\"/preferences\"",
		"id=\"host-tab\"", "id=\"node-tab\"", "切换 Hub", "生成配对码",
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
