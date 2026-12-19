// Run against a local VITE_MOCK=1 preview. No approvals or sends.
import { createRequire } from "node:module";
import assert from "node:assert/strict";

const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_CORE || "playwright-core");
const browser = await chromium.launch({ channel: "chrome" });
try {
  for (const width of [1366, 1024, 390, 320]) {
    const page = await browser.newPage({
      viewport: { width, height: 844 }, colorScheme: width === 390 ? "dark" : "light",
      serviceWorkers: "block",
    });
    const errors = [];
    const origin = "http://127.0.0.1:" + (process.argv[2] || "5174");
    await page.route("**/*", route => {
      const url = new URL(route.request().url());
      return url.origin === origin && !url.pathname.startsWith("/api/") && route.request().method() === "GET"
        ? route.continue() : route.abort();
    });
    page.setDefaultTimeout(4000);
    page.on("pageerror", error => errors.push(error.message));
    await page.goto(origin + "/?ui=2#/today");
    await page.locator(".desk-top .mock-tag").waitFor();
    const draft = page.getByLabel("让小刺去办");
    await draft.fill("对照草稿");
    await page.locator(".desk-trigger").click();
    await page.locator(".desk-drawer .agent-row").first().waitFor();
    await page.keyboard.press("Escape");
    await page.locator(".desk-switch button").last().click();
    await page.locator(".ask-conv").first().waitFor();
    await page.locator(".desk-switch button").first().click();
    await page.getByText("看上下文").first().click();
    await page.locator(".agent-panel").waitFor();
    await page.locator(".agent-panel-bar [aria-label=关闭]").click();
    await page.locator(".agent-panel").waitFor({state:"detached"});
    assert.equal(await draft.inputValue(), "对照草稿");
    if (width > 760) {
      await page.locator(".rail-agents .agent-row.is-idle").first().click();
      await page.locator(".session-page .session-back").click();
      await draft.waitFor();
      assert.equal(await draft.inputValue(), "对照草稿");
    }
    for (const selector of [".home-scroll", ".desk-top", ".desk-dock"]) {
      assert(await page.locator(selector).evaluate(e => e.scrollWidth <= e.clientWidth + 1), width + selector);
    }
    await page.getByRole("button", {name:"新建会话", exact:true}).click();
    const first = page.getByLabel("第一条消息");
    await first.waitFor();
    assert(await first.evaluate(e => document.activeElement === e));
    await first.fill("未发送");
    await page.locator(".new-session header button").click();
    await draft.waitFor();
    assert.equal(await draft.inputValue(), "对照草稿");
    assert.deepEqual(errors, []);
    await page.close();
    console.log(width, "passed");
  }
} finally {
  await browser.close();
}
