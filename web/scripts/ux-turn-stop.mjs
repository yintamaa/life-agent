// Run after make web. Only the built SPA and test fixtures are served.
// Both phone bridges are simulated. No real task or approval is modified.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { installFixtures } from "./ux-fixtures.mjs";

function setup(platform) {
  const now = new Date().toISOString();
  const task = { id: "sample", node: "test", workspace: "project", session_id: "thread", runtime: "codex",
    title: "核对本轮进度", status: "running", updated_at: now, turn_at: now, controls: { queue: true, ticket: "new" } };
  const main = { ...task, id: "main", session_id: "main", title: "小刺", team: { role: "main" } };
  const native = { ...task, state: "working", id: "ext", cwd: "/tmp/project", where: "终端", started_at: now,
    control: { channel: "app-server", lease: "test", turn_id: "turn-1", features: [] } };
  const mode = new URLSearchParams(location.search).get("sample");
  if (mode === "mirror") delete native.control.lease;
  if (mode === "approval") {
    native.state = "needs";
    native.control.pending = [{ id: "approval", title: "确认访问", detail: "测试文件" }];
  }
  if (mode === "queue") task.status = "queued";
  if (mode === "wait") task.runtime = "t3";
  if (mode === "team" || mode === "review") {
    task.parent_id = "main";
    task.team = mode === "team" ? { role: "sub" } : { role: "note", review_of: "worker" };
  }
  if (mode === "trae") task.runtime = "traecli";
  if (mode === "peer" || mode === "abort") {
    native.runtime = "claude-code";
    native.control = { channel: "peer", lease: "test", owner_input: mode === "abort", turn_id: "turn-1" };
  }
  if (mode === "agy") native.control = { channel: "agy-terminal", lease: "test" };
  if (mode === "acp") native.control = { channel: "agy-acp", lease: "test", turn_id: "turn-1", features: ["resume"] };
  if (mode === "agy" || mode === "acp") native.runtime = "agy";
  if (mode === "agy-read-only") {
    native.runtime = "agy";
    delete native.control;
  }
  const mirror = mode === "mirror" || mode === "approval";
  if (!mirror) native.session_id = "separate";
  const fallback = window.fetch;
  const posts = window.posts = [];
  window.fetch = async (path, init = {}) => {
    const { pathname, searchParams } = new URL(path, location.href);
    if (init.method === "POST") {
      const body = JSON.parse(init.body || "{}");
      posts.push([pathname, body.action ?? null, body.turn_id ?? null]);
      if (window.holdStop) await new Promise(resolve => { window.releaseStop = resolve; });
      if (window.rejectStop) return Response.json({ error: "轮次已变化，请刷新" }, { status: 409 });
      if (pathname.endsWith("/cancel")) (pathname.includes("/main/") ? main : task).status = "cancelled";
      if (body.action === "interrupt" || body.action === "abort") native.state = "idle";
      return new Response(null, { status: 204 });
    }
    if (pathname === "/api/tasks") return Response.json(searchParams.get("origin") === (task.parent_id ? "automatic" : "manual") ? [task] : []);
    if (pathname === "/api/tasks/sample") return Response.json(task);
    if (pathname === "/api/tasks/main") return Response.json(main);
    if (pathname === "/api/outside") return Response.json([native]);
    if (pathname === "/api/approvals") return Response.json([]);
    if (pathname === "/api/assistant") return Response.json({ main, notes: [], agent: "xiaoci", agent_ready: true,
      runtime: "codex", runtimes: ["codex"], busy: main.status === "running", can_start_topic: false, queued: 0 });
    return fallback(path, init);
  };
  if (platform !== "web") window.LifeAgentPair = {
    ios: platform === "ios",
    async postMessage(raw) {
      const request = JSON.parse(raw);
      if (!request.id) return;
      const response = await window.fetch(request.path, request);
      this.onmessage({ data: JSON.stringify({ id: request.id, status: response.status, body: await response.text() }) });
    }
  };
}

const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_CORE || "playwright-core");
const browser = await chromium.launch({ channel: "chrome" });
const origin = "http://localhost";
const dist = new URL("../dist/", import.meta.url);
try {
  for (const [platform, width] of [["web", 1366], ["android", 320], ["ios", 390]]) {
    const mobile = platform !== "web";
    const client = platform === "ios" ? "LifeAgentIOS/0.2.1 LifeAgentSettings/1" : "LifeAgentAndroid/0.4.1";
    const page = await browser.newPage({ viewport: { width, height: 844 }, isMobile: mobile, hasTouch: mobile,
      userAgent: mobile ? `Mozilla/5.0 Mobile ${client} LifeAgentMenu/1 LifeAgentDraft/1` : undefined,
      serviceWorkers: "block", colorScheme: platform === "ios" ? "dark" : "light" });
    page.setDefaultTimeout(4500);
    const errors = [];
    page.on("pageerror", e => errors.push(e.message));
    await page.route("**/*", route => {
      const url = new URL(route.request().url());
      if (url.origin !== origin || route.request().method() !== "GET" || url.pathname.startsWith("/api/")) {
        errors.push(url.pathname);
        return route.abort();
      }
      return route.fulfill({ path: fileURLToPath(new URL(url.pathname.slice(1) || "index.html", dist)) });
    });
    await page.addInitScript({ content: `(${installFixtures})({interceptPages:true});(${setup})("${platform}");` });
    let sample = 0;
    const go = (mode, hash = "session?id=x:test:ext") => page.goto(origin + "/?case=" + (++sample) + "&sample=" + mode + "#/" + hash);
    const button = name => page.getByRole("button", { name, exact: true });
    const click = element => mobile ? element.tap() : element.click();
    const posts = () => page.evaluate(() => window.posts);
    const stop = button("停止本轮");
    const single = async (label = "停止本轮") => {
      const target = button(label);
      await target.waitFor();
      assert.equal(await page.locator('[aria-label="停止本轮"],[aria-label="请求停止"],[aria-label="停止等待"],[aria-label="取消排队"]').count(), 1);
      assert.equal(await page.getByRole("button", { name: /^(停止执行|中断|中断思考)$/ }).count(), 0);
      await (await target.elementHandle()).waitForElementState("stable");
      const bounds = await target.boundingBox();
      const minimum = mobile ? 44 : 36;
      assert(bounds.width >= minimum && bounds.height >= minimum && bounds.x >= 0 && bounds.x + bounds.width <= width + 1,
        JSON.stringify({ platform, url: page.url(), bounds }));
      assert(await target.evaluate(e => {
        const r = e.getBoundingClientRect();
        return e.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
      }));
    };
    await go("mirror", "today");
    if (mobile) await click(page.locator(".tabbar-item").filter({ hasText: "会话" }));
    else await button("查找会话").click();
    const picker = page.locator("dialog.session-search[open]");
    if (mobile) await click(picker.getByRole("button", { name: "筛选会话", exact: true }));
    await click(picker.getByRole("button", { name: "全部", exact: true }));
    await click(picker.getByRole("button", { name: "进行中", exact: true }));
    if (mobile) await click(picker.getByRole("button", { name: "查看 1 条会话", exact: true }));
    const matches = picker.locator(".session-row .agent-row");
    await matches.first().waitFor();
    assert.equal(await matches.count(), 1);
    await click(matches);
    await single();
    const input = page.getByLabel("继续会话", { exact: true });
    await input.fill("这段话不要发出");
    await page.evaluate(() => { window.holdStop = window.rejectStop = true; });
    await click(stop);
    await page.waitForFunction(() => !!window.releaseStop);
    await input.press("Escape");
    await page.evaluate(() => window.releaseStop());
    await page.getByText("轮次已变化，请刷新", { exact: true }).waitFor();
    assert.deepEqual(await posts(), [["/api/tasks/sample/cancel", null, null]]);
    assert.equal(await input.inputValue(), "这段话不要发出");
    await page.evaluate(() => { window.holdStop = window.rejectStop = false; });
    await input.press("Escape");
    await button("关闭任务").waitFor();
    assert.equal(await input.inputValue(), "这段话不要发出");
    assert.deepEqual((await posts()).map(p => p[0]), Array(2).fill("/api/tasks/sample/cancel"));
    await go("mirror");
    await button("查看任务").waitFor();
    assert.equal(await stop.count(), 0);
    await click(button("查看任务"));
    await single();
    assert.deepEqual(await posts(), []);
    await go("approval");
    await button("仅允许这次").waitFor();
    await button("拒绝").waitFor();
    assert.equal(await stop.count(), 0);
    assert.deepEqual(await posts(), []);
    await go("agy-read-only");
    await page.locator(".outside-foot-text").filter({ hasText: "当前只读" }).waitFor();
    assert.equal(await page.getByLabel("发给原会话").count(), 0);
    assert.equal(await stop.count(), 0);
    assert.deepEqual(await posts(), []);
    for (const mode of ["native", "peer", "abort", "agy", "acp"]) {
      await go(mode);
      const label = mode === "peer" ? "请求停止" : "停止本轮";
      await single(label);
      assert.equal(await page.locator(".task-head").getByRole("button", { name: label }).count(), 1);
      const editor = page.getByLabel("发给原会话");
      await editor.fill("保留原窗口草稿");
      if (mode === "native") {
        await page.evaluate(() => { window.rejectStop = true; });
        await editor.press("Escape");
        await page.getByText("轮次已变化，请刷新", { exact: true }).waitFor();
        assert.deepEqual(await posts(), [["/api/outside/test/ext/control", "interrupt", "turn-1"]]);
        assert.equal(await editor.inputValue(), "保留原窗口草稿");
        await page.evaluate(() => { window.rejectStop = false; window.posts.length = 0; });
      }
      if (mode === "abort") await editor.press("Escape");
      else await click(button(label));
      await button(label).waitFor({ state: "detached" });
      assert.equal(await editor.inputValue(), "保留原窗口草稿");
      assert.deepEqual(await posts(), [["/api/outside/test/ext/control", mode === "abort" ? "abort" : "interrupt", mode === "agy" ? null : "turn-1"]]);
    }
    for (const [mode, name] of [["queue", "取消排队"], ["wait", "停止等待"], ["trae", "停止本轮"],
      ["team", "停止本轮"], ["review", "停止本轮"]]) {
      await go(mode, "session?id=sample");
      await single(name);
      await click(button(name));
      await button("关闭任务").waitFor();
      assert.deepEqual(await posts(), [["/api/tasks/sample/cancel", null, null]]);
    }
    for (const route of ["today", "xiaoci"]) {
      await go("main", route);
      await single();
      await click(stop);
      await stop.waitFor({ state: "detached" });
      assert.deepEqual(await posts(), [["/api/tasks/main/cancel", null, null]]);
      await go("preview", route + "?agent=main");
      await page.locator(".agent-panel .task-head").getByRole("button", { name: "停止本轮" }).waitFor();
      await single();
      await click(page.locator(".agent-panel-bar [aria-label=关闭]"));
      await page.locator(".agent-panel").waitFor({ state: "detached" });
      await single();
      assert.deepEqual(await posts(), []);
    }
    assert.deepEqual(errors, []);
    console.log(platform, width, "one stop, target, retry, drafts, native, approvals, shortcuts and preview passed");
    await page.close();
  }
} finally { await browser.close(); }
