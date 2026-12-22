import { installFixtures } from "./ux-fixtures.mjs";
// Test-only server with no API proxy. No approvals or sends.
import { createServer } from "vite";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import assert from "node:assert/strict";

// Measure the actual line of text, not just its full-width containing block.
async function checkIntro(page, title) {
  await page.getByRole("heading", { name: title, exact: true }).waitFor();
  const centers = await page.locator(".new-session").evaluate(root =>
    [".first-message", ".desk-intro .hh", ".desk-intro h1", ".desk-intro p"].map(selector => {
      const element = root.querySelector(selector);
      const range = document.createRange();
      range.selectNodeContents(element);
      const box = element.matches("h1,p") ? range.getBoundingClientRect() : element.getBoundingClientRect();
      return box.width ? box.left + box.width / 2 : NaN;
    }));
  assert(Math.max(...centers) - Math.min(...centers) < 1, title + " 未居中 " + centers);
}

async function checkHome(page, width) {
  await page.locator(".ask-approval").first().waitFor();
  const errors = await page.locator(".home").evaluate(root => {
    const box = selector => root.querySelector(selector).getBoundingClientRect();
    const hero = box(".desk-landscape");
    const issues = [];
    const outer = root.getBoundingClientRect();
    if (outer.width > 620 && Math.abs(hero.left - outer.left - (outer.right - hero.right)) >= 1) issues.push("首页居中");
    for (const selector of [".priority-home", ".desk-switch", ".home-scroll > .home-col", ".home-ask"]) {
      const { left, right } = box(selector);
      if (Math.abs(left - hero.left) >= 1 || Math.abs(right - hero.right) >= 1) issues.push(selector);
    }
    if (Math.abs(box(".desk-bar").left - hero.left) >= 1 ||
        Math.abs(box(".desk-tools").right - hero.right) >= 1) issues.push("顶栏");
    for (const selector of [".priority-home h3", ".ask-head", ".ask-code"]) {
      if (Math.abs(box(selector).left - box(".desk-meta").left) >= 1) issues.push(selector);
    }
    const middle = selector => {
      const { top, height } = box(selector);
      return top + height / 2;
    };
    for (const selector of [".ask-head .ask-kind", ".ask-head .ask-time"]) {
      if (Math.abs(middle(selector) - middle(".ask-head .ask-icon")) >= 1) issues.push(selector);
    }
    return issues;
  });
  assert.deepEqual(errors, [], width + " 首页边界不齐 " + errors);
}

const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_CORE || "playwright-core");
const browser = await chromium.launch({ channel: "chrome" });
const server = await createServer({
  root: fileURLToPath(new URL("../", import.meta.url)),
  configFile: false, envFile: false, esbuild: { jsx: "automatic" },
  server: { host: "127.0.0.1", port: 0, hmr: false, watch: null },
});
try {
  await server.listen();
  const origin = new URL(server.resolvedUrls.local[0]).origin;
  for (const width of [1366, 1024, 761, 760, 390, 360, 320]) {
    const page = await browser.newPage({
      viewport: { width, height: 844 }, colorScheme: width === 390 ? "dark" : "light",
      serviceWorkers: "block", hasTouch: width <= 760, isMobile: width <= 760,
    });
    const errors = [];
    await page.route("**/*", route => {
      const url = new URL(route.request().url());
      return url.origin === origin && !url.pathname.startsWith("/api/") && route.request().method() === "GET"
        ? route.continue() : route.abort();
    });
    await page.addInitScript(installFixtures, { interceptPages: true });
    page.setDefaultTimeout(4000);
    page.on("request", request => {
      if (new URL(request.url()).pathname.startsWith("/api/")) errors.push("测试访问了后端 " + request.method());
    });
    page.on("response", response => {
      if (response.status() >= 500) errors.push("服务器错误 " + response.status());
    });
    page.on("pageerror", error => errors.push(error.message));
    // Existing bookmarks and installed clients may still supply the old query.
    // All of them must show the same workbench without a redirect or a new task.
    for (const entry of ["/#/new", "/?ui=2#/new", "/?ui=1#/new"]) {
      await page.goto(origin + entry);
      const first = page.getByLabel("第一条消息");
      await first.waitFor();
      assert.equal(await page.locator(".new-session .desk-intro").count(), 1, width + entry);
      assert.equal(await first.inputValue(), "");
      assert.equal(new URL(page.url()).hash, "#/new");
      await page.goto(origin + entry.replace("#/new", "#/today"));
      await page.locator(".home").waitFor();
      assert.equal(await page.locator(".desk-landscape").count(), 1, width + entry);
      assert.equal(await page.locator(".desk-dock").count(), 1, width + entry);
      assert.equal(await page.locator(".desk-switch button").count(), 2, width + entry);
    }
    if (width <= 760) {
      for (const entry of ["/", "/?ui=2"]) {
        await page.goto(origin + entry + "#/today");
        const tab = page.locator(".tabbar-item").filter({hasText: "会话"});
        const picker = page.locator("dialog.session-search[open]");
        await tab.tap();
        await picker.waitFor();
        const browsing = () => picker.evaluate(d => !d.querySelector("input:focus") && d.scrollWidth <= d.clientWidth);
        assert(await browsing());
        const search = picker.getByLabel("查找会话", {exact:true});
        assert(!await search.isVisible());
        const list = picker.locator(".session-results");
        await list.locator(".agent-row.activity-item").first().waitFor();
        assert(await list.evaluate(el => el.getBoundingClientRect().top <= 110), "列表前最多一行工具和一行项目");
        assert(await picker.locator(".session-tabs button, .session-actions").evaluateAll(
          buttons => buttons.length > 0 && buttons.every(b => b.offsetHeight >= 48 && b.offsetWidth >= 48)));
        const options = picker.getByRole("button", {name:"筛选会话", exact:true});
        await options.tap();
        const panel = picker.getByRole("dialog", {name:"筛选会话", exact:true});
        assert(await panel.locator("button").evaluateAll(buttons =>
          buttons.length >= 13 && buttons.every(b => b.offsetHeight >= 48 && b.offsetWidth >= 48 && b.scrollWidth <= b.clientWidth + 1)));
        await panel.getByRole("button", {name:"已隐藏", exact:true}).tap();
        await panel.getByRole("button", {name:"恢复默认筛选"}).tap();
        await picker.getByRole("button", {name:"全部", exact:true}).tap();
        await panel.getByRole("button", {name:/查看 .* 条会话/}).tap();
        await panel.waitFor({state:"detached"});
        assert(await browsing());
        const row = picker.locator(".agent-row.is-idle").first();
        const term = (await row.locator(".agent-row-title").innerText()).slice(0, 3);
        await picker.getByRole("button", {name:"搜索会话", exact:true}).tap();
        assert(await search.evaluate(el => el === document.activeElement));
        await search.fill(term);
        await row.tap();
        await page.locator(".session-page").waitFor();
        await page.goBack();
        await picker.waitFor();
        assert.equal(await search.inputValue(), term);
        assert(await browsing());
        await picker.getByRole("button", {name:"清除并收起搜索", exact:true}).tap();
        await picker.getByRole("button", {name:"搜索会话", exact:true}).tap();
        await picker.getByRole("button", {name:"搜索消息", exact:true}).tap();
        await picker.getByRole("button", {name:"会话", exact:true}).tap();
        assert.equal(await search.inputValue(), "");
        assert(await browsing());
        await page.goBack();
        await picker.waitFor({state:"detached"});
        assert.equal(new URL(page.url()).hash, "#/today");
        await tab.tap();
        await picker.getByRole("button", {name:"搜索会话", exact:true}).tap();
        assert(await picker.evaluate(d => !!d.querySelector("input:focus")));
        await picker.getByRole("button", {name:"收起搜索", exact:true}).tap();
        assert(!await search.isVisible());
        await picker.getByLabel("关闭搜索").tap();
        await picker.waitFor({state:"detached"});
      }
    }
    await page.goto(origin + "/#/today");
    await page.locator(".desk-top").waitFor();
    await checkHome(page, width);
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
    await checkIntro(page, "想从哪里开始？");
    await first.fill("未发送");
    if (width <= 760) {
      const original = page.viewportSize();
      await page.setViewportSize({ width, height: 360 });
      await page.locator(".desk-intro").waitFor({ state: "hidden" });
      for (const selector of [".first-tools .session-choices > .model-trigger:first-child", ".first-tools .btn-primary"]) {
        const visible = await page.locator(selector).evaluate(e => {
          const box = e.getBoundingClientRect();
          return box.top >= 0 && box.bottom <= innerHeight &&
            e.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2));
        });
        assert(visible, "软键盘挡住会话操作 " + width + selector);
      }
      await page.setViewportSize(original);
    }
    await page.locator(".new-session header button[aria-label=返回]").click();
    await draft.waitFor();
    assert.equal(await draft.inputValue(), "对照草稿");
    await page.getByRole("button", {name:"继续草稿", exact:true}).click();
    await checkIntro(page, "继续写草稿");
    assert.equal(await first.inputValue(), "未发送");
    await page.getByRole("button", {name:"清空草稿", exact:true}).click();
    await page.getByRole("button", {name:"取消", exact:true}).click();
    assert.equal(await first.inputValue(), "未发送");
    await page.locator(".new-session header button[aria-label=返回]").click();
    await draft.waitFor();
    assert.equal(await draft.inputValue(), "对照草稿");
    const visit = route => page.evaluate(r => { location.hash = "/" + r; }, route);
    if (width <= 760) {
      const original = page.viewportSize();
      await visit("xiaoci");
      await page.setViewportSize({ width, height: 360 });
      const composer = page.locator(".assistant-composer");
      await composer.locator("textarea").fill("核对第一次点按");
      const send = composer.locator('button[aria-label="发送"]');
      // Cancel the click in capture phase. No message should reach the app.
      // Record the original physical point, without a locator retry after blur.
      await send.evaluate(button => {
        document.addEventListener("click", event => {
          event.preventDefault();
          event.stopImmediatePropagation();
          button.dataset.hit = String(button.contains(event.target));
        }, { once: true, capture: true });
      });
      // The example composer has fewer rows than a configured runtime.
      // Catch a jumping header even when the example still has room.
      const head = page.locator(".assistant-head");
      const before = await head.boundingBox();
      const rect = await send.boundingBox();
      assert(rect && rect.y >= 0 && rect.y + rect.height <= 360);
      await page.touchscreen.tap(rect.x + rect.width / 2, rect.y + rect.height / 2);
      assert.equal(await send.getAttribute("data-hit"), "true", "输入框失焦后发送按钮移位 " + width);
      assert.equal((await head.boundingBox()).height, before.height, "失焦后页头跳动 " + width);
      assert.equal(await composer.locator("textarea").inputValue(), "核对第一次点按");
      await page.setViewportSize(original);
    }
    await visit("personal");
    const todo = page.getByLabel("新待办");
    await todo.fill("检查草稿");
    await todo.press("Enter");
    await page.getByRole("checkbox", { name: "检查草稿" }).click();
    await visit("memory");
    await page.getByRole("heading", { name: "会话恢复" }).waitFor();
    await page.getByRole("button", { name: "知识库", exact: true }).click();
    await page.getByLabel("搜索全库").waitFor();
    await visit("dev");
    await page.getByRole("heading", { name: "修复连接" }).waitFor();
    await page.locator(".tabs").getByText("Meego 交付").click();
    await page.locator(".studio-scroll").waitFor();
    await visit("personal");
    await page.getByRole("button", { name: /已完成/ }).click();
    assert(await page.getByRole("checkbox", { name: "检查草稿" }).isChecked());
    assert.deepEqual(errors, []);
    await page.close();
    console.log(width, "passed");
  }
} finally {
  await server.close();
  await browser.close();
}
