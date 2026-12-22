// Run after make web. Serve only local build files. No CLI, account, live
// service, pairing or message send is involved in this browser regression.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { installFixtures } from "./ux-fixtures.mjs";

function quotaFixture(platform) {
  const fallback = window.fetch;
  const calls = window.quotaCalls = [];
  let lists = 0, reads = 0;
  window.fetch = async (path, init = {}) => {
    const u = new URL(path, location.href);
    if (u.pathname === "/api/tasks/t261119-d4e5f6") {
      const task = await (await fallback(path, init)).json();
      const role = new URLSearchParams(location.search).get("sample");
      if (role === "team" || role === "review") {
        task.parent_id = "main";
        task.team = role === "team" ? {role:"sub"} : {role:"note", review_of:"worker"};
      }
      return Response.json(task);
    }
    if (u.pathname !== "/api/usage/quota") return fallback(path, init);
    const runtime = u.searchParams.get("runtime");
    calls.push([init.method || "GET", runtime]);
    if (!runtime) {
      if (!lists++) return Response.json({}, {status:404});
      return Response.json([
        {node:"test", runtime:"codex", status:"ready"},
        {node:"test", runtime:"agy", status:"ready"},
        {node:"test", runtime:"t3", status:"detected"},
        {node:"offline", status:"offline"},
      ]);
    }
    if (runtime === "codex" && !reads++) return Response.json({runtime, status:"timeout"});
    if (runtime === "agy") await new Promise(resolve => { window.finishSlow = resolve; });
    return Response.json({runtime, status:"ok", windows:[{minutes:300, remaining_percent:runtime === "agy" ? 73 : 0}]});
  };
  if (platform !== "web") window.LifeAgentPair = {
    ios:platform === "ios",
    async postMessage(raw) {
      const input = JSON.parse(raw);
      if (!input.id) return;
      const response = await window.fetch(input.path, input);
      this.onmessage({data:JSON.stringify({id:input.id, status:response.status, body:await response.text()})});
    },
  };
}

const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_CORE || "playwright-core");
const browser = await chromium.launch({channel:"chrome"});
const origin = "http://localhost";
const dist = new URL("../dist/", import.meta.url);
try {
  for (const [platform, width] of [["web",1366], ["android",320], ["ios",390]]) {
    const mobile = platform !== "web";
    const page = await browser.newPage({viewport:{width,height:844}, isMobile:mobile, hasTouch:mobile,
      colorScheme:platform === "ios" ? "dark" : "light", serviceWorkers:"block"});
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    await page.route("**/*", route => {
      const url = new URL(route.request().url());
      if (url.origin !== origin || url.pathname.startsWith("/api/") || route.request().method() !== "GET") {
        errors.push(url.pathname);
        return route.abort();
      }
      return route.fulfill({path:fileURLToPath(new URL(url.pathname.slice(1) || "index.html", dist))});
    });
    await page.addInitScript({content:`(${installFixtures})({interceptPages:true});(${quotaFixture})("${platform}");`});
    const click = el => mobile ? el.tap() : el.click();
    const panel = page.locator(".usage-panel:visible");
    const button = name => panel.getByRole("button", {name,exact:true});
    const calls = () => page.evaluate(() => window.quotaCalls);
    await page.goto(origin + "/#/today");
    const draft = page.locator("textarea:visible").first();
    await draft.fill("未发送的文字");
    const entry = page.locator(".usage-button:visible").first();
    await click(entry);
    await click(panel.getByText("近 30 天", {exact:true}));
    assert.deepEqual(await calls(), []);
    await click(button("套餐额度"));
    await panel.getByText(/请先更新 Hub/).waitFor();
    await click(button("重试"));
    await panel.getByText(/电脑已离线/).waitFor();
    await click(button("重试查询 Codex · test"));
    await panel.getByText("剩余 0%").waitFor();
    assert.ok(await panel.getByText("正在查询套餐额度…").isVisible());
    assert.deepEqual(await calls(), [null,null,"codex","agy","codex"].map(runtime => ["GET",runtime]));
    await click(button("Token 用量"));
    assert.equal(await panel.locator(".usage-ranges button").last().getAttribute("aria-pressed"), "true");
    await page.evaluate(() => window.finishSlow());
    await click(button("套餐额度"));
    await panel.getByText("剩余 0%").waitFor();
    assert.equal(await panel.getByText("剩余 73%").count(), 0);
    await page.evaluate(() => window.finishSlow());
    await panel.getByText("剩余 73%").waitFor();
    assert.ok(await panel.evaluate(p => p.scrollWidth <= p.clientWidth));
    if (mobile) await page.goBack();
    else await page.keyboard.press("Escape");
    await panel.waitFor({state:"hidden"});
    assert.equal(await draft.inputValue(), "未发送的文字");
    assert.ok(await entry.evaluate(el => document.activeElement === el));
    await page.goto(origin + "/?sample=agent#/agents?tab=usage");
    await click(button("套餐额度"));
    await panel.getByText(/请先更新 Hub/).waitFor();
    const toggle = page.locator(".language-toggle:visible");
    await click(toggle);
    await panel.getByText(/Update the Hub/).waitFor();
    assert.deepEqual(await calls(), [["GET", null]]);
    await click(toggle);
    await click(button("重试"));
    await panel.getByText(/工具响应超时/).waitFor();
    await page.evaluate(() => window.finishSlow());
    await panel.getByText("剩余 73%").waitFor();
    const before = await calls();
    await click(toggle);
    await panel.getByText("73% left").waitFor();
    assert.equal(await button("Plan limits").getAttribute("aria-pressed"), "true");
    assert.deepEqual(await calls(), before);
    assert.ok(await panel.evaluate(p => p.scrollWidth <= p.clientWidth));
    await click(toggle);
    for (const sample of ["xiaoci","ordinary","team","review","preview"]) {
      const route = sample === "xiaoci" ? "xiaoci" : sample === "preview"
        ? "today?agent=t261119-d4e5f6" : "session?id=t261119-d4e5f6";
      await page.goto(origin + "/?sample=" + sample + "#/" + route);
      if (sample !== "xiaoci") await page.locator(".task-head").first().waitFor();
      const trigger = sample === "preview" && mobile ? page.locator(".agent-panel-bar .usage-button") : entry;
      await click(trigger);
      assert.deepEqual(await calls(), []);
      await click(button("套餐额度"));
      await panel.getByText(/请先更新 Hub/).waitFor();
      await click(button("重试"));
      await panel.getByText(/工具响应超时/).waitFor();
      await click(button("重试查询 Codex · test"));
      await panel.getByText("剩余 0%").waitFor();
      await page.evaluate(() => window.finishSlow());
      await panel.getByText("剩余 73%").waitFor();
      await click(button("关闭用量统计"));
      await panel.waitFor({state:"hidden"});
      assert.equal(new URL(page.url()).hash,"#/" + route);
    }
    assert.deepEqual(errors, []);
    console.log(platform, width, "quota, retry, cancellation, draft, Agent entry, sessions and preview passed");
    await page.close();
  }
} finally {
  await browser.close();
}
