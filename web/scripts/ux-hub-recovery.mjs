// Exercise the production bundle with a stalled document API and no live Hub.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { installFixtures } from "./ux-fixtures.mjs";

function setup(platform) {
  const base = window.fetch;
  const state = window.connectionTest = { mode: "offline", writes: [], reports: [], models: 0 };
  window.fetch = async (path, init = {}) => {
    const url = new URL(path, location.href).pathname;
    if (init.method && init.method !== "GET") {
      state.writes.push(url);
      return new Response(null, {status: 403});
    }
    if (url === "/api/counts" && state.mode === "stalled") {
      // An iOS request crosses a JSON bridge. The browser keeps the abort
      // signal and must ignore the native response when it finally arrives.
      if (platform === "ios") {
        await new Promise(resolve => { state.finishCounts = resolve; });
        return base(path, init);
      }
      return new Promise((_, reject) => init.signal.addEventListener("abort", () => reject(init.signal.reason)));
    }
    if (url === "/api/outside" && state.mode === "waiting") {
      await new Promise(resolve => { state.finish = resolve; });
    }
    if (url === "/api/session/models" || url === "/api/assistant/models") state.models++;
    if (url === "/api/tasks") {
      const origin = new URL(path, location.href).searchParams.get("origin");
      if (state.mode === "task-error" && origin === (platform === "ios" ? "automatic" : "manual")) {
        return new Response(null, {status: platform === "android" ? 503 : 500});
      }
      if (state.mode === "managed" && origin === "manual") {
        const tasks = await (await base(path, init)).json();
        const {node, runtime, session_id} = window.uxFixtures.outside[0];
        return Response.json([{...tasks[0], node, runtime, session_id, status:"running"}]);
      }
    }
    if ((state.mode === "offline" && (url === "/api/counts" || url.startsWith("/api/outside") ||
        url === "/api/nodes" || url === "/api/session/models" || url === "/api/assistant/models")) ||
        (state.mode === "list-error" && url === "/api/outside")) {
      return new Response(null, {status: 503});
    }
    return base(path, init);
  };
  if (platform !== "web") window.LifeAgentPair = {
    ios: platform === "ios",
    async postMessage(raw) {
      const request = JSON.parse(raw);
      if (request.workspace) state.reports.push(request.workspace);
      if (!request.id) return;
      const response = await window.fetch(request.path, request);
      this.onmessage({data: JSON.stringify({id: request.id, status: response.status, body: await response.text()})});
    },
  };
}

const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_CORE || "playwright-core");
const browser = await chromium.launch({channel:"chrome"});
const origin = "http://localhost";
const dist = new URL("../dist/", import.meta.url);
try {
  for (const [platform, width, native] of [
    ["web",1280,false], ["android",320,false], ["ios",390,false], ["android",360,true], ["ios",375,true],
  ]) {
    const mobile = platform !== "web";
    const client = platform === "ios" ? "LifeAgentIOS/0.4" : "LifeAgentAndroid/0.6";
    const page = await browser.newPage({viewport:{width,height:680}, isMobile:mobile, hasTouch:mobile,
      userAgent:mobile ? "Mozilla/5.0 Mobile " + client + " LifeAgentMenu/1 LifeAgentSettings/1" + (native ? " LifeAgentRecovery/1" : "") : undefined,
      serviceWorkers:"block", colorScheme:platform === "ios" ? "dark" : "light"});
    page.setDefaultTimeout(12000);
    const errors = [];
    page.on("pageerror", e => errors.push(e.message));
    await page.route("**/*", r => {
      const url = new URL(r.request().url());
      if (url.origin !== origin || r.request().method() !== "GET" || url.pathname.startsWith("/api/")) {
        errors.push(url.pathname);
        return r.abort();
      }
      return r.fulfill({path:fileURLToPath(new URL(url.pathname.slice(1) || "index.html", dist))});
    });
    await page.addInitScript({content:"(" + installFixtures + ")({interceptPages:true});(" + setup + ")(" + JSON.stringify(platform) + ");"});
    await page.goto(origin + "/#/session?id=x:test:claude:test");
    const notice = page.locator(".desk-recovery");
    const footer = page.locator(".outside-foot");
    const pill = page.locator(".task-detail .task-pill");
    const mode = (mode, signal = false) => page.evaluate(({mode,signal}) => {
      window.connectionTest.mode = mode;
      if (signal) window.dispatchEvent(new Event("online"));
    }, {mode,signal});
    const click = target => mobile ? target.tap() : target.click();
    const disconnected = async () => {
      if (native) {
        await page.waitForFunction(() => window.connectionTest.reports.at(-1) === "offline");
        assert.equal(await notice.count(), 0);
      } else {
        await notice.getByText("暂时连不上工作台").waitFor();
        assert.equal(await notice.locator("a").count(), Number(mobile));
        if (mobile) {
          const settings = notice.locator("a");
          assert.equal(await settings.getAttribute("href"), "life-agent://phone/settings");
          // Verify that a finger can reach the link without opening a system URL.
          await settings.tap({trial:true});
        }
        const back = await page.locator(".session-back").boundingBox();
        const box = await notice.boundingBox();
        assert.ok(back.y >= box.y + box.height - 1, "recovery must not cover Back");
        assert.ok(await notice.evaluate(el => el.scrollWidth <= el.clientWidth));
      }
      await pill.getByText("状态未知").waitFor();
      assert.equal(await footer.count(), 0);
    };
    await disconnected();
    if (mobile && !native) {
      const readable = await notice.evaluate(el => {
        el.style.fontSize = "28px";
        const label = el.querySelector("[role=status]");
        const fits = label.offsetHeight <= 2 * parseFloat(getComputedStyle(label).lineHeight) &&
          el.scrollWidth <= el.clientWidth && [...el.querySelectorAll("a,button")].every(button => {
            const r = button.getBoundingClientRect();
            return r.height >= 44 && button.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
          });
        el.style.removeProperty("font-size");
        return fits;
      });
      assert.ok(readable, "at twice the text size, status and actions must still fit");
      const settings = notice.locator("a");
      const position = await settings.boundingBox();
      await mode("stalled");
      await click(notice.getByRole("button",{name:"重试"}));
      await notice.getByRole("button",{name:"检测中…",disabled:true}).waitFor();
      assert.deepEqual(await settings.boundingBox(), position, "retry must not move phone settings");
      await mode("offline", true);
      await notice.getByRole("button",{name:"重试"}).waitFor();
      if (platform === "ios") {
        await page.evaluate(() => window.connectionTest.finishCounts());
        await disconnected();
      }
    }
    await mode("waiting", native);
    if (!native) await click(notice.getByRole("button",{name:"重试"}));
    await page.waitForFunction(() => !!window.connectionTest.finish);
    await notice.waitFor({state:"hidden"});
    assert.equal(await page.getByText(/暂时无法直连|仅能查看|请在原窗口/).count(), 0);
    await page.evaluate(() => { window.connectionTest.mode = "ok"; window.connectionTest.finish(); });
    await footer.getByText(/仅能查看.*电脑上的终端/).waitFor();
    if (native) assert.equal(await page.evaluate(() => window.connectionTest.reports.at(-1)), "online");
    await click(page.getByRole("button", {name:"创建分支",exact:true}));
    const draft = page.locator("#fork-input");
    await draft.fill("keep this draft");
    await mode("list-error", true);
    await footer.getByText(/未能更新会话列表/).waitFor();
    assert.equal(await notice.count(), 0);
    await mode("ok");
    await click(footer.getByRole("button",{name:"重试"}));
    await footer.getByText(/仅能查看/).waitFor();
    await mode(mobile ? "offline" : "stalled", true);
    await disconnected();
    assert.equal(await draft.inputValue(), "keep this draft");
    await mode("ok", true);
    await footer.getByText(/仅能查看/).waitFor();
    assert.equal(await draft.inputValue(), "keep this draft");
    // The window list can be right while the task list is unreachable.
    // Retrying must restore the owner without trying to attach to its mirror.
    await page.evaluate(() => { window.uxFixtures.outside[0].state = "working"; });
    await mode("task-error", true);
    await footer.getByText(/未能更新会话列表/).waitFor();
    await pill.getByText("状态未知", {exact:true}).waitFor();
    assert.equal(await notice.count(), 0);
    assert.equal(await footer.getByText(/仅能查看/).count(), 0);
    await page.evaluate(() => { window.uxFixtures.outside[0].control = {channel:"peer"}; });
    await mode("task-error", true);
    await page.locator(".outside-controls").getByText("原会话状态待更新").waitFor();
    await mode("managed");
    await click(footer.getByRole("button",{name:"重试"}));
    await page.getByRole("button",{name:"查看任务",exact:true}).waitFor();
    await footer.getByText(/本轮由工作台执行/).waitFor();
    assert.equal(await draft.inputValue(), "keep this draft");
    await page.evaluate(() => { delete window.uxFixtures.outside[0].control; });
    await page.evaluate(() => Object.assign(window.uxFixtures.outside[0], {where:"VS Code", state:"needs"}));
    await mode("ok", true);
    await footer.getByText(/正在等你确认.*VS Code/).waitFor();
    await page.evaluate(() => Object.assign(window.uxFixtures.outside[0], {state:"idle", control:{channel:"peer",lease:"test"}}));
    await mode("ok", true);
    const connected = page.locator('.outside-controls[data-connection="ready"]');
    await connected.getByRole("button", {name:"断开连接"}).waitFor();
    assert.equal(await connected.locator(".connection-label").count(), 0);
    assert.equal(await footer.count(), 0);
    await mode("offline", true);
    await disconnected();
    await page.locator(".outside-controls").getByText("原会话状态待更新").waitFor();
    await mode("ok", true);
    await connected.getByRole("button", {name:"断开连接"}).waitFor();
    assert.equal(await connected.locator(".connection-label").count(), 0);

    // Returning from the native pairing screen while offline refreshes
    // the active model picker. Reconnect must repair it without sending.
    await page.evaluate(() => { location.hash = "#/new"; });
    const composer = page.locator(".new-session textarea");
    await composer.fill("still editing");
    await page.locator(".new-session .first-tools button[aria-label^=模型]").waitFor();
    await mode("offline", true);
    await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
    const failed = page.getByText("无法读取模型和思考等级", {exact: false});
    await failed.waitFor();
    const reads = () => page.evaluate(() => window.connectionTest.models);
    const before = await reads();
    await mode("ok", true);
    await failed.waitFor({state:"hidden"});
    await page.waitForFunction(n => window.connectionTest.models > n, before);
    assert.equal(await reads(), before + 1);
    assert.equal(await composer.inputValue(), "still editing");
    assert.equal(await page.getByRole("button", {name:"发送",exact:true}).isEnabled(), true);

    await page.evaluate(() => { location.hash = "#/xiaoci"; });
    const assistant = page.locator(".assistant-composer textarea");
    const picker = page.locator(".assistant-composer button[aria-label^=小刺模型]");
    await picker.waitFor();
    await assistant.fill("another draft");
    await mode("offline", true);
    await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
    await page.getByRole("button", {name:"重试加载模型"}).waitFor();
    const beforeAssistant = await reads();
    await mode("ok", true);
    await picker.waitFor();
    assert.equal(await reads(), beforeAssistant + 1);
    assert.equal(await assistant.inputValue(), "another draft");

    // Opening the composer with the Hub unreachable used to leave the
    // workspace selector disabled even after the rest of the app recovered.
    await mode("offline", true);
    await page.evaluate(() => { location.hash = "#/new"; });
    await page.locator(".new-session .workspace-notice").getByRole("button", {name:"重试"}).waitFor();
    await mode("ok", true);
    await page.locator(".new-session .first-tools button[aria-label^=模型]").waitFor();
    assert.equal(await composer.inputValue(), "still editing");
    assert.equal(await page.getByRole("button", {name:"发送",exact:true}).isEnabled(), true);
    assert.deepEqual(await page.evaluate(() => window.connectionTest.writes), []);
    assert.deepEqual(errors, []);
    console.log(platform, width, native ? "native" : "web", "outage, retry, draft, list error, read-only, approval and control passed");
    await page.close();
  }
} finally { await browser.close(); }
