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
    await page.keyboard.press("Escape");
  });
  await visit("xiaoci", ".assistant", async () => {
    if (width < 761) await tabs("assistant");
  });
  await visit("personal", ".pt-list");
  await visit("messages", ".inbox-sources", () => tabs("messages"));
  await visit("messages?channels=1", "dialog[open], .modal-scrim", null, "channels");
  await page.keyboard.press("Escape");
  await page.locator(".channel-guide-button:focus").waitFor().catch(() => failures.push(width + " 渠道关闭焦点丢失"));
  if (page.url().includes("channels=")) failures.push(width + " 渠道关闭后刷新会重开");
  await visit("agents?tab=resident", ".agent-library", () => tabs("agents"));
  await visit("todo", ".task-scope", async () => {
    await tabs("tasks");
    await main.getByRole("button", { name: "自动化", exact: true }).click();
    await main.getByRole("tab", { name: /待审批/ }).click();
    await record("approvals", "main.main");
    if (await main.locator(".task-scope button:enabled").count()) failures.push(width + " 审批视图仍可切换来源");
    await main.getByRole("tab", { name: /进行中/ }).click();
    if (await main.locator('.task-scope button[aria-pressed=true]').textContent() !== "自动化") failures.push(width + " 审批返回未恢复来源");
  });
  await visit("memory", ".memory-page", () => tabs("memory"));
  await visit("dev", ".studio", () => tabs("dev"));
  await visit("settings", ".pref-browser, .settings-page");
  for (const id of ["general", "assistant", "messages", "notifications"]) {
    await visit("settings?section=" + id, ".pref-browser, .settings-page", null, "settings-" + id);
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
