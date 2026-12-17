import { writeFile } from "node:fs/promises";
import { resolve } from "node:path";

// Enumerate the application's real views and tabs against synthetic data only.
// Leave all approvals, deliveries, external sends and account actions untouched.
export async function auditPages(page, origin, out, width, failures) {
  const report = [];
  const main = page.locator("main.main");
  const go = async route => {
    await page.goto(origin + "/#/" + route);
    await page.waitForFunction(key => location.hash.startsWith("#/" + key), route);
  };
  const record = async (name, selector, screenshot = true) => {
    const root = page.locator(selector).first();
    await root.waitFor({ state: "visible", timeout: 3500 });
    if (name === "today") await page.locator(".home-headline").filter({ hasNotText: "正在看一圈" }).waitFor();
    await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
    const summary = await root.evaluate(el => {
      el = el.closest("dialog, main") || el;
      const controls = [...el.querySelectorAll("button, input, select, textarea, a, summary")].filter(e => e.getClientRects().length);
      const label = e => (e.getAttribute("aria-label") || e.innerText || e.title || e.placeholder || "").trim().slice(0, 45);
      return {
        controls: controls.length,
        unnamed: controls.filter(e => !label(e) && !e.labels?.length && !e.querySelector("title")).length,
        small: controls.filter(e => Math.min(e.offsetWidth, e.offsetHeight) < 24).map(label).slice(0, 10),
        overflow: Math.max(0, document.documentElement.scrollWidth - innerWidth, el.scrollWidth - el.clientWidth),
        alerts: [...el.querySelectorAll("[role=alert]")].map(label),
      };
    });
    if (summary.overflow > 2) failures.push(width + " " + name + " 横向溢出 " + summary.overflow);
    report.push({ name, ...summary });
    if (screenshot) await page.screenshot({ path: resolve(out, width + "-" + name + ".png"), animations: "disabled" });
  };
  async function visit(route, selector, action, name = route.split("?")[0]) {
    try {
      await go(route);
      await record(name, selector);
      await action?.();
    } catch (error) {
      failures.push(width + " " + name + " " + error.message.slice(0, 180));
    }
  }
  async function tabs(name) {
    const list = main.locator(".page-head .tabs button.tab:visible");
    const count = await list.count();
    if (!count) throw Error("未渲染标签");
    for (let i = 0; i < count; i++) {
      const tab = list.nth(i);
      await tab.click({ timeout: 2500 });
      await page.waitForFunction(index => document.querySelectorAll("main .page-head .tabs button.tab")[index]?.classList.contains("is-active"), i, { timeout: 2000 });
      await record(name + "-" + i, "main.main", name !== "messages" || i === 3);
    }
  }
  await visit("today", ".home", async () => {
    await page.keyboard.press("Control+k");
    await record("search", "dialog.session-search[open]");
    const sources = page.getByRole("group", { name: "搜索来源" });
    for (const name of ["平台派生", "全部", "人工触发"]) {
      await sources.getByRole("button", { name, exact: true }).click();
      if (await sources.locator('[aria-pressed=true]').innerText() !== name) throw Error("来源切换失败");
      if (width > 760 && await page.locator('.rail-agents .origin-switch [aria-pressed=true]').innerText() !== name)
        throw Error("侧栏与搜索来源不同步");
    }
    await page.keyboard.press("Escape");
  });
  await visit("xiaoci", ".assistant", async () => {
    if (width < 761) await tabs("assistant");
    const toggle = main.locator("button.wall-title");
    const edge = async target => {
      const position = { x: 3, y: 3 };
      if (width < 761) await target.tap({ position });
      else await target.click({ position });
    };
    const expanded = await toggle.getAttribute("aria-expanded");
    await edge(toggle);
    await main.locator('button.wall-title[aria-expanded=' + (expanded !== "true") + ']').waitFor();
    const size = await toggle.boundingBox();
    const position = { x: size.width - 3, y: size.height / 2 };
    if (width < 761) await toggle.tap({ position });
    else await toggle.click({ position });
    await main.locator('button.wall-title[aria-expanded=' + expanded + ']').waitFor();
    await toggle.press("Shift+Tab");
    await toggle.focus();
    if (!await toggle.evaluate(e => e.matches(":focus-visible") && getComputedStyle(e).outlineStyle !== "none"))
      throw Error("已完成缺少键盘焦点");
    await edge(main.locator(".role-board a"));
    await page.waitForURL("**/#/agents?tab=resident");
  });
  await visit("personal", ".pt-list", async () => {
    const list = main.locator(".pt-list");
    await list.getByLabel("新待办").fill("模拟待办");
    await list.getByLabel("新待办").press("Enter");
    await list.getByText("编辑", { exact: true }).click();
    await list.getByLabel("编辑标题").fill("修改后");
    await list.getByLabel("编辑标题").press("Enter");
    const item = list.getByRole("checkbox", { name: "修改后" });
    await item.click();
    await item.waitFor({ state: "detached" });
    await list.getByRole("button", { name: /已完成/ }).click();
    await item.waitFor();
    if (!await item.isChecked()) throw Error("待办完成状态丢失");
    await item.click();
    await item.waitFor({ state: "detached" });
    await list.getByRole("button", { name: /待处理/ }).click();
    await item.waitFor();
  });
  await visit("messages", ".inbox-sources", () => tabs("messages"));
  await visit("messages?channels=1", "dialog[open], .modal-scrim", null, "channels");
  await page.keyboard.press("Escape");
  await page.locator(".channel-guide-button:focus").waitFor().catch(() => failures.push(width + " 渠道关闭焦点丢失"));
  if (page.url().includes("channels=")) failures.push(width + " 渠道关闭后刷新会重开");
  await visit("agents?tab=resident", ".agent-library", () => tabs("agents"));
  await visit("memory", ".memory-page", () => tabs("memory"));
  await visit("dev", ".studio", () => tabs("dev"));
  await visit("settings", ".pref-browser, .settings-page");
  if (await main.locator(".pref-browser").count()) {
    for (const id of ["general", "assistant", "messages", "notifications"]) {
      await visit("settings?section=" + id, ".pref-browser[data-detail=true] .pref-detail", null, "settings-" + id);
    }
  } else if (await main.locator(".settings-page summary").count()) {
    await main.locator(".settings-page summary").first().click();
    await record("settings-browser", ".settings-page details[open]");
  }
  await visit("session?id=t261119-d4e5f6", ".session-page .composer", null, "session");
  const outside = await page.evaluate(async () => {
    const { mock } = await import("/src/mock.ts");
    const { api } = await import("/src/api.ts");
    const o = mock.outside()[0];
    o.control = { channel: "peer", lease: "mock", owner_input: true };
    window.sends = [];
    api.outsideControl = async (_, __, body) => { window.sends.push(body); };
    window.dispatchEvent(new Event("focus"));
    return "x:" + encodeURIComponent(o.node) + ":" + o.id;
  });
  await visit("session?id=" + encodeURIComponent(outside), ".native-composer", async () => {
    const input = page.getByLabel("发给原会话");
    await input.press("Enter");
    await input.fill("第一行");
    await input.press("Shift+Enter");
    await input.pressSequentially("abc");
    await input.dispatchEvent("keydown", { key: "Enter", isComposing: true });
    if (await page.evaluate(() => window.sends.length)) throw Error("空值或选词误发");
    await input.press("Enter");
    if (!await page.evaluate(() => window.sends.length === 1 && window.sends[0].action === "owner" &&
        window.sends[0].text === "第一行\nabc")) throw Error("原会话回车与主按钮行为不一致");
  }, "native");
  await writeFile(resolve(out, width + "-inventory.json"), JSON.stringify(report, null, 2));
}
