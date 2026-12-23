// Run after make web. Only the built SPA and test fixtures are served.
// Both phone bridges are simulated. No real task or approval is modified.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { installFixtures } from "./ux-fixtures.mjs";

function setup(platform) {
  sessionStorage.clear();
  localStorage.clear();
  const now = new Date().toISOString();
  const task = { id: "sample", node: "test", workspace: "project", session_id: "thread", runtime: "codex",
    title: "核对本轮进度", status: "running", updated_at: now, turn_at: now, controls: { queue: true, ticket: "new" } };
  const main = { ...task, id: "main", session_id: "main", title: "小刺", team: { role: "main" } };
  const native = { ...task, state: "working", id: "ext", cwd: "/tmp/project", where: "终端", started_at: now,
    control: { channel: "app-server", lease: "test", turn_id: "turn-1", features: [] } };
  const mode = new URLSearchParams(location.search).get("sample");
  if (mode === "mirror") delete native.control.lease;
  if (mode === "approval" || mode === "native-approval") {
    native.state = "needs";
    native.control.pending = [{ id: "approval", title: "确认访问", detail: "测试文件" }];
  }
  if (mode === "queue") task.status = "queued";
  if (mode === "waiting") task.status = "waiting_approval";
  if (mode === "delivery") task.id = "delivery-demo";
  if (mode === "native-queue") native.control.features = ["queue", "images"];
  if (mode === "idle") task.status = "idle";
  if (mode === "wait") task.runtime = "t3";
  if (mode === "team" || mode === "review") {
    task.parent_id = "main";
    task.team = mode === "team" ? { role: "sub" } : { role: "note", review_of: "worker" };
  }
  if (mode === "trae") task.runtime = "traecli";
  if (mode === "team" || mode === "review" || mode === "waiting" || mode === "delivery") task.controls = {};
  if (["queue", "wait", "trae", "idle"].includes(mode)) delete task.controls.ticket;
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
  const bodies = window.bodies = [];
  window.fetch = async (path, init = {}) => {
    const { pathname, searchParams } = new URL(path, location.href);
    if (init.method === "POST") {
      const body = JSON.parse(init.body || "{}");
      bodies.push(body);
      posts.push([pathname, body.action ?? null, body.turn_id ?? null]);
      if (window.holdStop) await new Promise(resolve => { window.releaseStop = resolve; });
      if (window.dropReply) throw new TypeError("Failed to fetch");
      if (window.rejectStop) return Response.json({ error: "轮次已变化，请刷新" }, { status: 409 });
      if (pathname.endsWith("/cancel")) (pathname.includes("/main/") ? main : task).status = "cancelled";
      if (pathname.endsWith("/input")) task.status = "running";
      if (pathname === "/api/assistant/messages") return Response.json(main);
      if (body.action === "interrupt" || body.action === "abort") native.state = "idle";
      return new Response(null, { status: 204 });
    }
    if (pathname === "/api/tasks") return Response.json(searchParams.get("origin") === (task.parent_id ? "automatic" : "manual") ? [task] : []);
    if (pathname === "/api/tasks/" + task.id) return Response.json(task);
    if (pathname === "/api/tasks/main") return Response.json(main);
    if (pathname === "/api/outside") return Response.json([native]);
    if (pathname === "/api/approvals") return Response.json([]);
    if (pathname === "/api/session/models" || pathname === "/api/assistant/models") return Response.json({
      runtime: "codex", can_effort: true, default: "example", models: [{ id: "example", efforts: ["low", "high"] }] });
    if (pathname === "/api/assistant") return Response.json({ main, notes: [], agent: "xiaoci", agent_ready: true,
      ticket: mode === "steer" && main.status === "running" ? "assistant-ticket" : undefined,
      runtime: "codex", runtimes: ["codex"], busy: main.status === "running", can_start_topic: false, queued: 0 });
    return fallback(path, init);
  };
  if (platform !== "web") window.LifeAgentPair = {
    ios: platform === "ios",
    async postMessage(raw) {
      const request = JSON.parse(raw);
      if (!request.id) return;
      if (request.path.endsWith("/cancel") && request.body != null) throw Error("Unexpected stop payload");
      try {
        const response = await window.fetch(request.path, request);
        this.onmessage({ data: JSON.stringify({ id: request.id, status: response.status, body: await response.text() }) });
      } catch (e) {
        this.onmessage({ data: JSON.stringify({ id: request.id, error: e.message }) });
      }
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
    const client = platform === "ios" ? "LifeAgentIOS/0.4.2" : "LifeAgentAndroid/0.6.4";
    const page = await browser.newPage({ viewport: { width, height: 844 }, isMobile: mobile, hasTouch: mobile,
      userAgent: mobile ? `Mozilla/5.0 Mobile ${client} LifeAgentSettings/1 LifeAgentMenu/1 LifeAgentRecovery/1 LifeAgentDraft/1` : undefined,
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
    const bodies = () => page.evaluate(() => window.bodies);
    const sent = () => page.waitForFunction(() => window.posts.length);
    const stop = button("停止本轮");
    const send = button("发送");
    const sameSpot = async (original, next) => {
      await next.waitFor();
      const r = await next.boundingBox();
      assert(Math.abs(r.x + r.width / 2 - original.x - original.width / 2) < 1 &&
        Math.abs(r.y + r.height / 2 - original.y - original.height / 2) < 1,
        JSON.stringify({ platform, url: page.url(), original, r }));
    };
    const single = async (label = "停止本轮") => {
      const target = button(label);
      await target.waitFor();
      assert.equal(await page.locator('[aria-label="停止本轮"],[aria-label="请求停止"],[aria-label="停止等待"],[aria-label="取消排队"]').count(), 1);
      assert.equal(await page.getByRole("button", { name: /^(停止执行|中断|中断思考)$/ }).count(), 0);
      assert.equal(await page.locator(".task-head").getByRole("button", { name: label }).count(), 0);
      assert.equal(await target.getAttribute("type"), "button");
      assert(await target.evaluate(e => e.matches(".turn-button:last-child") &&
        !!e.closest(".native-send, .composer-send, .turn-footer") && e.querySelector("svg").getBoundingClientRect().width > 0));
      await (await target.elementHandle()).waitForElementState("stable");
      const bounds = await target.boundingBox();
      const minimum = mobile ? 44 : 36;
      assert(bounds.width >= minimum && bounds.height >= minimum && bounds.x >= 0 && bounds.x + bounds.width <= width + 1,
        JSON.stringify({ platform, url: page.url(), bounds }));
      assert(await target.evaluate(e => {
        const r = e.getBoundingClientRect();
        return e.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
      }));
      return bounds;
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
    const initial = await single();
    const input = page.getByLabel("继续会话", { exact: true });
    assert.equal(await page.locator(".composer-send button").count(), 1);
    await input.fill("这段话不要发出");
    await sameSpot(initial, stop);
    await button("插话").waitFor();
    await button("排到下一轮").waitFor();
    // Android WebView can miss an alert first mounted with its error text.
    const feedback = page.locator(".task-composer").getByRole("alert");
    const region = await feedback.elementHandle();
    assert.equal(await region.getAttribute("aria-atomic"), "true");
    assert.equal(await region.textContent(), "");
    await page.evaluate(() => { window.holdStop = window.rejectStop = true; });
    await click(stop);
    await page.waitForFunction(() => !!window.releaseStop);
    await input.press("Escape");
    await page.evaluate(() => window.releaseStop());
    await feedback.filter({ hasText: /^轮次已变化，请刷新$/ }).waitFor();
    assert(await feedback.evaluate((node, previous) => node === previous, region));
    for (const control of [stop, input]) {
      assert(await control.evaluate((e, alert) => document.getElementById(e.getAttribute("aria-describedby")) === alert,
        region));
    }
    assert.deepEqual(await posts(), [["/api/tasks/sample/cancel", null, null]]);
    assert.equal(await input.inputValue(), "这段话不要发出");
    await page.evaluate(() => { window.holdStop = window.rejectStop = false; });
    await input.press("Escape");
    await button("关闭任务").waitFor();
    await sameSpot(initial, send);
    assert.equal(await feedback.textContent(), "");
    assert.equal(await send.getAttribute("aria-describedby"), null);
    assert.equal(await input.getAttribute("aria-describedby"), null);
    assert.equal(await input.inputValue(), "这段话不要发出");
    assert.deepEqual((await posts()).map(p => p[0]), Array(2).fill("/api/tasks/sample/cancel"));
    // A fast second tap must not submit the draft that survived a stop.
    await go("basic", "session?id=sample");
    await input.fill("保留这条未发送的内容");
    const beforeStop = await single();
    await click(stop);
    await sameSpot(beforeStop, send);
    const x = beforeStop.x + beforeStop.width / 2, y = beforeStop.y + beforeStop.height / 2;
    if (mobile) await page.touchscreen.tap(x, y);
    else await page.mouse.click(x, y);
    assert.deepEqual(await posts(), [["/api/tasks/sample/cancel", null, null]]);
    assert.equal(await input.inputValue(), "保留这条未发送的内容");
    await send.press("Enter");
    await page.waitForFunction(() => window.posts.length === 2);
    assert.equal((await posts())[1][0], "/api/tasks/sample/input");
    assert.equal((await bodies())[1].text, "保留这条未发送的内容");
    await sameSpot(beforeStop, stop);

    await go("idle", "session?id=sample");
    await input.fill("开始新的一轮");
    const idle = await send.boundingBox();
    await click(send);
    await sameSpot(idle, stop);
    await click(stop);
    assert.deepEqual(await posts(), [["/api/tasks/sample/input", null, null]]);
    // A real edit in between is intentional, even on a fast local Hub.
    await input.fill("新的草稿");
    await click(stop);
    await send.waitFor();
    assert.equal(await input.inputValue(), "新的草稿");
    await input.fill("编辑后发送");
    await click(send);
    await stop.waitFor();
    assert.deepEqual((await posts()).map(p => p[0]), [
      "/api/tasks/sample/input", "/api/tasks/sample/cancel", "/api/tasks/sample/input",
    ]);
    assert.equal((await bodies())[2].text, "编辑后发送");

    for (const [mode, route, field] of [
      ["basic", "session?id=sample", "继续会话"],
      ["native", "session?id=x:test:ext", "发给原会话"],
      ["main", "xiaoci", "给小刺的消息"],
      ["main", "today", "让小刺去办"],
    ]) {
      await go(mode, route);
      const draft = page.getByLabel(field, { exact: true });
      await draft.fill("未收到停止回执时保留");
      await page.evaluate(() => { window.dropReply = true; });
      await click(stop);
      await page.getByText("未确认是否已停止。请先查看本轮状态，再决定是否重试。", { exact: true }).waitFor();
      assert.equal(await draft.inputValue(), "未收到停止回执时保留");
      const beforeRetry = await posts();
      assert.equal(beforeRetry.length, 1);
      await page.evaluate(() => { window.dropReply = false; });
      await click(stop);
      await stop.waitFor({ state: "detached" });
      assert.deepEqual(await posts(), [...beforeRetry, ...beforeRetry]);
      assert.equal(await draft.inputValue(), "未收到停止回执时保留");
    }

    for (const [label, mode] of [["插话", "steer"], ["排到下一轮", "queue"]]) {
      await go("basic", "session?id=sample");
      await input.fill("只发一次");
      await click(button(label));
      await sent();
      assert.deepEqual(await posts(), [["/api/tasks/sample/action", null, null]]);
      const [body] = await bodies();
      assert.equal(body.mode, mode);
      assert.equal(body.text, "只发一次");
      assert.equal(!!body.ticket, mode === "steer");
      await single();
    }
    await go("team", "session?id=sample");
    await input.fill("留在本页的草稿");
    await click(button("排到下一轮"));
    await button("取消发送").waitFor();
    assert.equal(await stop.getAttribute("aria-keyshortcuts"), null);
    await input.press("Escape");
    await button("取消发送").waitFor({ state: "detached" });
    assert.deepEqual(await posts(), []);
    await click(button("排到下一轮"));
    await click(stop);
    await send.waitFor();
    assert.equal(await input.inputValue(), "留在本页的草稿");
    assert.deepEqual(await posts(), [["/api/tasks/sample/cancel", null, null]]);
    await go("waiting", "session?id=sample");
    await input.fill("审批中先起草");
    await single();
    assert.equal(await page.locator(".composer-send button").count(), 1);
    await click(stop);
    await send.waitFor();
    assert.equal(await input.inputValue(), "审批中先起草");
    await go("delivery", "session?id=delivery-demo");
    await single();
    assert.equal(await stop.getAttribute("aria-keyshortcuts"), null);
    await click(stop);
    await stop.waitFor({ state: "detached" });
    assert.deepEqual(await posts(), [["/api/tasks/delivery-demo/cancel", null, null]]);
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
    await go("native-approval");
    await button("仅允许这次").waitFor();
    await single();
    assert.equal(await stop.getAttribute("aria-keyshortcuts"), null);
    await click(stop);
    await sent();
    assert.deepEqual(await posts(), [["/api/outside/test/ext/control", "interrupt", "turn-1"]]);
    await go("native-queue");
    await page.getByLabel("发给原会话").fill("只排队");
    await click(button("排到下一轮"));
    await sent();
    assert.deepEqual(await posts(), [["/api/outside/test/ext/control", "queue", "turn-1"]]);
    await single();
    await go("agy-read-only");
    await page.locator(".outside-foot-text").filter({ hasText: "当前只读" }).waitFor();
    assert.equal(await page.getByLabel("发给原会话").count(), 0);
    assert.equal(await stop.count(), 0);
    assert.deepEqual(await posts(), []);
    for (const mode of ["native", "peer", "abort", "agy", "acp"]) {
      await go(mode);
      const label = mode === "peer" ? "请求停止" : "停止本轮";
      await single(label);
      assert.equal(await page.locator(".native-send button").count(), 1);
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
      const mainSpot = await single();
      assert.equal(await page.locator(".composer-send button").count(), 1);
      const draft = page.getByLabel(route === "today" ? "让小刺去办" : "给小刺的消息", { exact: true });
      await draft.fill("不要发送");
      await button("排到下一轮").waitFor();
      await click(stop);
      await stop.waitFor({ state: "detached" });
      await sameSpot(mainSpot, route === "today" ? button("交给小刺") : send);
      assert.equal(await draft.inputValue(), "不要发送");
      assert.deepEqual(await posts(), [["/api/tasks/main/cancel", null, null]]);
      for (const steer of [false, true]) {
        await go("steer", route);
        await single();
        await draft.fill("本轮或下一轮");
        await click(button(steer ? "插话" : "排到下一轮"));
        await sent();
        assert.deepEqual(await posts(), [["/api/assistant/messages", null, null]]);
        const [body] = await bodies();
        assert.equal(body.mode, steer ? "steer" : undefined);
        assert.equal(body.ticket, steer ? "assistant-ticket" : undefined);
        assert.equal(body.text, "本轮或下一轮");
      }
      await go("preview", route + "?agent=main");
      await page.locator(".agent-panel .task-composer").getByRole("button", { name: "停止本轮" }).waitFor();
      await single();
      await click(page.locator(".agent-panel-bar [aria-label=关闭]"));
      await page.locator(".agent-panel").waitFor({ state: "detached" });
      await single();
      assert.deepEqual(await posts(), []);
    }
    // Opening the keyboard can put the actions below the viewport. Tap at
    // the original screen coordinates so automation cannot scroll them in.
    if (mobile) {
      for (const [mode, hash, selector] of [
        ["basic", "session?id=sample", ".task-composer"],
        ["peer", "session?id=x:test:ext", ".native-composer"],
        ["steer", "today", ".home-ask"],
        ["steer", "xiaoci", ".assistant-composer"],
      ]) {
        await go(mode, hash);
        await click(button("Switch to English"));
        const area = page.locator(selector + " textarea");
        const draft = "Please keep the draft and review three items first.";
        await area.fill(draft);
        await page.setViewportSize({ width, height: 360 });
        await page.locator("html[data-keyboard]").waitFor();
        const target = button(mode === "peer" ? "Request stop" : "Stop turn");
        await (await target.elementHandle()).waitForElementState("stable");
        const rect = await target.boundingBox();
        assert((await area.boundingBox()).width >= 128);
        assert(rect.y >= 0 && rect.y + rect.height <= 360 && rect.x + rect.width <= width + 1,
          JSON.stringify({ platform, hash, rect }));
        await page.touchscreen.tap(rect.x + rect.width / 2, rect.y + rect.height / 2);
        await target.waitFor({ state: "detached" });
        assert.equal(await area.inputValue(), draft);
        assert.deepEqual(await posts(), [mode === "peer" ? ["/api/outside/test/ext/control", "interrupt", "turn-1"] :
          [mode === "basic" ? "/api/tasks/sample/cancel" : "/api/tasks/main/cancel", null, null]]);
        await page.setViewportSize({ width, height: 844 });
      }
    }
    assert.deepEqual(errors, []);
    console.log(platform, width, "one stop, target, retry, drafts, native, approvals, shortcuts and preview passed");
    await page.close();
  }
} finally { await browser.close(); }
