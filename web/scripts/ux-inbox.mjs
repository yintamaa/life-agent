// Use the production bundle and synthetic APIs. No writes may reach the Hub.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { installFixtures } from "./ux-fixtures.mjs";

function setup(platform) {
  // Simulate upgrading a browser that last viewed the old workbench tab.
  history.replaceState({ inboxMode: "work" }, "");
  const fallback = window.fetch;
  const state = window.inboxFixture = { mode: new URLSearchParams(location.search).get("fixture"), posts: [] };
  const id = "extension:larkx:larkx";
  const date = new Date().toISOString();
  const error = (status = 503) => Response.json({ error: "暂时无法连接" }, { status });
  window.fetch = async (path, init = {}) => {
    const { pathname, searchParams } = new URL(path, location.href);
    const { mode } = state;
    const history = mode === "history" || mode === "login-history" || mode === "readonly-history";
    const login = mode === "login" || mode === "login-history" || mode === "login-before-source";
    const paused = mode === "paused" || mode === "history" || mode === "readonly-history";
    const connected = mode === "connected" || mode === "connected-error";
    const chat = { id: "saved", title: "本地群聊", platform: "feishu", kind: "group", source: id,
      last_preview: "已保存的内容", last_message_at: date, unread: 0, mentions: 0, can_send: false };
    const source = { id, name: "飞书（LarkAgentX）", platform:"feishu", counts: {all: history || connected ? 1 : 0},
      state: paused ? "disabled" : login ? "error" : "ok", can_start: mode === "paused", can_login: login };
    if (init.method && init.method !== "GET") {
      state.posts.push(pathname);
      if (pathname.endsWith("/login")) return Response.json({flow:"demo", interval:120, issuer:"测试"});
      if (pathname.endsWith("/start")) state.mode = "login";
      return new Response(null, {status:204});
    }
    if (pathname === "/api/sources") {
      if (mode === "sources-error") return error();
      if (paused && history && !searchParams.has("counts")) return Response.json([]);
      if (mode === "login-before-source") {
        state.mode = "login";
        return Response.json([{...source, state:"disabled", can_login:false}]);
      }
      if (mode === "phone") return Response.json([{id:"sms",platform:"sms",name:"短信",state:"connecting"}]);
      return Response.json(paused || login || connected ? [source] : []);
    }
    if (pathname === "/api/connections") {
      if (mode === "slow") await new Promise(resolve => setTimeout(resolve,3300));
      if (mode === "denied" || mode === "permissions-revoked" || mode === "readonly-history") return error(403);
      if (mode === "plugin-error") return error();
      return Response.json(mode === "paused" || login || connected ?
        [{...source, enabled:!paused, version:"1", login:login ? "available" : connected ? "signed_in" : ""}] : []);
    }
    if (pathname === "/api/conversations") {
      if (mode === "list-error" || mode === "connected-error") return error();
      if (history && searchParams.get("source") === id) chat.title = "飞书历史群聊";
      return Response.json((history || connected) && searchParams.get("view") === "all" ? [chat] : []);
    }
    if (pathname === "/api/conversations/saved") return Response.json(chat);
    if (pathname === "/api/device/info") return Response.json({ingest:mode === "phone", manage:mode !== "denied"});
    return fallback(path, init);
  };
  if (platform !== "web") window.LifeAgentPair = {
    ios:platform === "ios",
    async postMessage(raw) {
      const request = JSON.parse(raw);
      if (!request.id) return;
      const response = await window.fetch(request.path, request);
      this.onmessage({ data:JSON.stringify({ id: request.id, status: response.status, body: await response.text() }) });
    }
  };
}

const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_CORE || "playwright-core");
const browser = await chromium.launch({ channel:"chrome" });
const origin = "http://localhost";
const dist = new URL("../dist/",import.meta.url);
try {
  for (const [platform,width] of [["web",1280],["android",320],["ios",390]]) {
    const mobile = platform !== "web";
    const client = platform === "ios" ? "LifeAgentIOS/0.2.2" : "LifeAgentAndroid/0.4.2";
    const page = await browser.newPage({viewport:{width,height:760},isMobile:mobile,hasTouch:mobile,
      userAgent:mobile ? "Mozilla/5.0 Mobile " + client + " LifeAgentMenu/1 LifeAgentSettings/1" : undefined,
      serviceWorkers:"block",colorScheme:platform === "ios" ? "dark" : "light"});
    page.setDefaultTimeout(12000);
    const errors = [];
    page.on("pageerror", e => errors.push(e.message));
    await page.route("**/*", r => {
      const url = new URL(r.request().url());
      if (url.origin !== origin || r.request().method() !== "GET" || url.pathname.startsWith("/api/")) {
        errors.push(url.pathname);
        return r.abort();
      }
      return r.fulfill({path:fileURLToPath(new URL(url.pathname.slice(1) || "index.html",dist))});
    });
    await page.addInitScript({content:"(" + installFixtures + ")({interceptPages:true});(" + setup + ")(" + JSON.stringify(platform) + ");"});
    const go = (mode, hash="messages") => page.goto(origin + "/?fixture=" + mode + "#/" + hash);
    const change = mode => page.evaluate(mode => { window.inboxFixture.mode = mode; }, mode);
    const posts = () => page.evaluate(() => window.inboxFixture.posts.map(path => path.split("/").pop()));
    const click = element => mobile ? element.tap() : element.click();
    const main = page.locator(".messages-page");
    const dialog = page.locator(".connection-dialog");
    const button = (scope, name) => scope.getByRole("button", {name,exact:true});
    const empty = main.getByText("尚未连接消息渠道",{exact:true});
    const checkInbox = async () => {
      assert.equal(await main.locator(".inbox-tabs, .activity-inbox, .activity-item").count(),0);
      assert.doesNotMatch(await main.innerText(), /审批测试|任务记录|查看工作台消息/);
      assert.equal(await main.evaluate(el => el.scrollWidth <= el.clientWidth),true);
    };
    const showHistory = async () => {
      await click(button(dialog,"查看本地历史"));
      // Wait for the filtered response, not the previous unfiltered rows.
      await main.getByRole("listbox", {name:"聊天列表"}).getByText("飞书历史群聊").waitFor();
      await main.getByRole("group", {name:"聊天筛选"}).waitFor();
      assert.deepEqual(await posts(),[]);
    };
    const checkActivity = async picker => {
      await picker.locator(".activity-item").getByText("审批测试").waitFor();
      assert.ok(await picker.evaluate(el => el.scrollWidth <= el.clientWidth));
      const tabs = picker.locator(".session-tabs button");
      assert.ok(await tabs.evaluateAll(nodes => nodes.every(b => b.scrollWidth <= b.clientWidth + 1)));
      if (mobile) {
        const controls = picker.locator(".session-tabs button, .activity-filters button, .activity-controls button");
        assert.ok(await controls.evaluateAll(nodes => nodes.every(b => b.offsetWidth >= 48 && b.offsetHeight >= 48)));
      }
    };
    await go("empty","today");
    await click(page.locator(mobile ? ".tabbar" : ".sidebar").getByRole("button",{name:/^(?:[0-9+]+ *)?消息/}).first());
    await empty.waitFor();
    await checkInbox();
    await click(main.locator(".feishu-recovery summary"));
    await main.getByText(/LarkAgentX/).waitFor();
    await click(button(main,"Switch to English"));
    await main.getByText("No channels connected",{exact:true}).waitFor();
    await main.getByText(/LarkAgentX/).waitFor();
    assert.equal(await main.locator(".feishu-recovery").evaluate(el => el.open),true);
    await checkInbox();
    await click(mobile ? button(page.locator(".tabbar"),"Sessions") : button(page.locator(".sidebar"),"Find session"));
    const activity = page.locator(".session-search");
    await click(button(activity,"Session activity"));
    await checkActivity(activity);
    await click(button(activity,"Close search"));
    await activity.waitFor({state:"detached"});
    await click(button(main,"切换到中文"));
    await empty.waitFor();
    assert.deepEqual(await posts(),[]);
    await click(main.locator(".phone-receiver-help summary"));
    await main.getByText(/电脑未开启 Android 消息接收/).waitFor();
    if (platform === "ios") await main.getByText(/iOS 无法读取/).waitFor();
    await checkInbox();
    await click(button(main,"渠道管理"));
    await dialog.getByText("未配置",{exact:true}).waitFor();
    assert.equal(await dialog.locator(".connection-card, .connection-qr").count(),0);
    await page.keyboard.press("Escape");
    await page.locator(".channel-guide-button:focus").waitFor();
    await click(mobile ? button(page.locator(".tabbar"),"会话") : button(page.locator(".sidebar"),"查找会话"));
    const picker = page.locator(".session-search");
    await click(button(picker,"会话动态"));
    await checkActivity(picker);
    await click(button(picker,"将本机筛选结果标为已读"));
    await click(button(picker,"未读"));
    await picker.getByText("本机已全部读完").waitFor();
    await click(button(picker,"关闭搜索"));
    await picker.waitFor({state:"detached"});
    await empty.waitFor();
    assert.deepEqual(await posts(),[]);

    await go("empty","settings?setup=channels");
    await page.getByText(/以前用过飞书/).waitFor();
    await click(page.getByRole("link",{name:"渠道管理"}));
    await dialog.locator(".feishu-recovery").waitFor();
    await click(button(dialog,"关闭"));
    await empty.waitFor();
    assert.doesNotMatch(page.url(), /channels=/);
    await page.reload();
    await empty.waitFor();
    assert.equal(await dialog.count(),0);

    for (const [mode,label,retry] of [["sources-error","渠道状态加载失败","重试"],["list-error","消息列表加载失败","重新加载"]]) {
      await go(mode);
      await main.getByText(new RegExp(label)).waitFor();
      await checkInbox();
      await change("empty");
      await click(button(main,retry));
      await empty.waitFor();
    }
    await go("connected-error");
    await main.getByText("聊天列表加载失败",{exact:true}).waitFor();
    await checkInbox();
    await change("connected");
    await click(button(main,"重新加载"));
    await main.getByRole("listbox",{name:"聊天列表"}).getByText("本地群聊").waitFor();
    assert.deepEqual(await posts(),[]);
    await go("plugin-error","messages?channels=1");
    await dialog.getByText(/插件状态读取失败/).waitFor();
    assert.equal(await dialog.locator(".feishu-recovery").count(),0);
    await change("empty");
    await click(button(dialog,"重试"));
    await dialog.getByText(/没有配置消息渠道/).waitFor();
    await go("denied","messages?channels=1");
    await dialog.getByText(/此设备只能查看渠道/).waitFor();
    await dialog.locator(".feishu-recovery").waitFor();
    assert.equal(await dialog.locator(".connection-actions").count(),0);
    await change("connected");
    await click(button(dialog,"重新检查"));
    await dialog.getByText(/已连接。/).waitFor();
    assert.equal(await dialog.locator(".feishu-recovery").count(),0);
    assert.deepEqual(await posts(),[]);

    await change("permissions-revoked");
    await dialog.getByText(/此设备只能查看渠道/).waitFor();
    assert.equal(await dialog.locator(".connection-actions").count(),0);
    assert.deepEqual(await posts(),[]);

    if (!mobile) {
      await go("slow","messages?channels=1");
      await dialog.getByText(/没有配置消息渠道/).waitFor();
      assert.deepEqual(await posts(),[]);
    }
    await go("phone");
    await main.getByText("等待手机首次上传").waitFor();
    await checkInbox();
    await go("readonly-history","settings?setup=channels");
    await page.getByText(/已停用的连接和本地历史/).waitFor();
    await click(page.getByRole("link",{name:"渠道管理"}));
    await dialog.getByText(/此设备只能查看渠道/).waitFor();
    assert.equal(await dialog.locator(".connection-actions").count(),0);
    await showHistory();
    await go("history","messages?channels=1");
    await dialog.getByText("仅本地历史").waitFor();
    assert.equal(await dialog.locator("h3").count(),0);
    await showHistory();
    await checkInbox();
    await click(button(main,"Switch to English"));
    await main.getByRole("listbox",{name:"Chat list"}).getByText("飞书历史群聊").waitFor();
    await main.getByRole("group",{name:"Filter chats"}).waitFor();
    await click(button(main,"切换到中文"));
    assert.deepEqual(await posts(),[]);
    await go("login-history","messages?channels=1");
    await showHistory();
    assert.equal(await main.locator(".feishu-login").count(),0);
    await go("paused","messages?channels=1");
    await dialog.getByText("已停用",{exact:true}).waitFor();
    assert.equal(await dialog.locator(".connection-card").count(),1);
    assert.equal(await dialog.locator(".feishu-recovery").count(),0);
    await click(button(dialog,"启用飞书"));
    await dialog.getByText("待登录",{exact:true}).waitFor();
    assert.deepEqual(await posts(),["start"]);
    await click(button(dialog,"扫码登录"));
    await button(main,"取消登录").waitFor();
    await click(button(main,"取消登录"));
    await button(main,"扫码登录").waitFor();
    assert.deepEqual(await posts(),["start","login","cancel"]);
    await go("login-before-source","messages?channels=1");
    await click(button(dialog,"扫码登录"));
    await click(button(main,"取消登录"));
    assert.deepEqual(await posts(),["login","cancel"]);
    assert.deepEqual(errors,[]);
    console.log(platform,width,"消息与会话、未配置、只读、历史、停用、扫码取消、手机接收和重试通过");
    await page.close();
  }
} finally {
  await browser.close();
}
