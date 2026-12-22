import { installFixtures } from "./ux-fixtures.mjs";
// Run from the repository root. Use a clean browser and mock data only.
import { auditPages } from "./ux-pages.mjs";
import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { createRequire } from "node:module";
import { createServer } from "vite";

export async function capture(out, checkStorage = true, source = resolve("web"), cacheDir) {
  const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_CORE || "playwright-core");
  await mkdir(out, { recursive: true });
  const server = await createServer({
    root: source, cacheDir, configFile: false, envFile: false,
    esbuild: { jsx: "automatic" },
    server: { host: "127.0.0.1", port: 0, hmr: false, watch: null },
  });
  let browser;
  const failures = [];
  const contrast = [];
  try {
    await server.listen();
    const origin = new URL(server.resolvedUrls.local[0]).origin;
    browser = await chromium.launch({ channel: "chrome", headless: true });
    await Promise.all([[1366, 900, "light"], [390, 844, "dark"]].map(async ([width, height, colorScheme]) => {
      const page = await browser.newPage({ viewport: { width, height }, colorScheme, serviceWorkers: "block", hasTouch: width < 760 });
      await page.addInitScript(installFixtures);
      page.setDefaultTimeout(8000);
      let attemptsForSetup = 0;
      await page.route("**/*", route => {
        const url = new URL(route.request().url());
        if (url.origin === origin && route.request().method() === "GET") {
          const reply = json => route.fulfill({ json });
          if (url.pathname === "/api/knowledge") {
            if (url.searchParams.get("q") === "恢复" && ++attemptsForSetup === 1)
              return route.fulfill({ status: 503, json: { error: "模拟连接中断" } });
            return reply({ last: {}, items: [{ id: "sample", title: "会话恢复", project: "示例", kind: "经验",
              body: "切换会话保留草稿。", source: "示例", state: url.searchParams.get("state"), updated: Date.now() }] });
          }
          if (url.pathname === "/api/library") return reply({ items: [], total: 0, sources: [], groups: [] });
          if (url.pathname === "/api/dev/deliveries") return reply({ profiles: [], runs: [] });
          if (url.pathname === "/api/dev") return reply({ sources: [{ repo: "demo/ui", mode: "notify" }],
            events: [{ id: "sample", repo: "demo/ui", thread: "#1", kind: "issue", title: "修复连接", detail: "恢复输入", created: Date.now(), state: "notice" }] });
        }
        if (url.origin === origin && url.pathname === "/api/personal-todos") {
          if (route.request().method() === "POST") {
            const item = route.request().postDataJSON();
            todos.set(item.id, { ...item, revision: item.revision + 1, tasks: [] });
            return route.fulfill({ status: 204 });
          }
          return route.fulfill({ json: [...todos.values()] });
        }
        return url.origin === origin && !url.pathname.startsWith("/api/") ? route.continue() : route.abort();
      });
      page.on("pageerror", error => failures.push(width + " " + error.message.slice(0, 180)));
      const button = name => page.getByRole("button", { name, exact: true });
      const activate = name => width < 760 ? button(name).tap() : button(name).press("Enter");
      const shot = name => page.screenshot({ path: resolve(out, width + "-" + name + ".png"), animations: "disabled" });
      try {
        await page.goto(origin + "/#/today");
        await page.waitForFunction(() => !!window.uxFixtures);
        await page.locator(".desk-landscape h1").filter({ hasNotText: "正在更新" }).waitFor();
        await shot("today");
        const initial = await page.evaluate(() => document.documentElement.dataset.palette);
        await activate("外观与主题");
        async function measureButtons(state) {
          for (const name of ["栗子", "松林", "海湾", "紫藤", "莓果"]) {
            await activate(name);
            const ratios = await page.locator("dialog[open]").evaluate(dialog => {
              const ctx = document.createElement("canvas").getContext("2d");
              function luminance(color) {
                ctx.fillStyle = color;
                ctx.fillRect(0, 0, 1, 1);
                const [r, g, b] = Array.from(ctx.getImageData(0, 0, 1, 1).data, x => x / 255)
                  .map(x => x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4);
                return r * .2126 + g * .7152 + b * .0722;
              }
              function ratio(a, b) {
                const x = luminance(a), y = luminance(b);
                return (Math.max(x, y) + .05) / (Math.min(x, y) + .05);
              }
              const button = getComputedStyle(dialog.querySelector("footer button:last-child"));
              const surface = getComputedStyle(dialog).backgroundColor;
              return {
                text: ratio(button.color, button.backgroundColor),
                boundary: ratio(button.borderTopStyle === "none" ? button.backgroundColor : button.borderTopColor, surface),
              };
            });
            contrast.push({ state, name, colorScheme, ...ratios });
            if (ratios.text < 4.5 || ratios.boundary < 3) failures.push(name + " " + colorScheme + " 主按钮对比度不足");
          }
        }
        await measureButtons("应用");
        await activate("海湾");
        await shot("palette");
        await page.keyboard.press("Escape");
        await page.waitForFunction(id => document.documentElement.dataset.palette === id, initial);
        await activate("外观与主题");
        await activate("松林");
        await activate("应用");
        await page.reload();
        await page.waitForFunction(() => document.documentElement.dataset.palette === "pine");
        await page.evaluate(() => {
          const original = Storage.prototype.setItem;
          Storage.prototype.setItem = function (key, value) {
            if (window.allowSave) return original.call(this, key, value);
            throw new DOMException("blocked", "SecurityError");
          };
        });
        await activate("外观与主题");
        await activate("紫藤");
        const target = await button("应用").boundingBox();
        await activate("应用");
        if (checkStorage && width < 760) {
          await page.touchscreen.tap(target.x + target.width / 2, target.y + target.height / 2);
          await button("重试保存").waitFor();
        }
        await shot("storage");
        if (checkStorage) {
          await page.locator("dialog[open] [role=alert]").waitFor();
          await measureButtons("重试保存");
          for (let tab = 0; tab < 4; tab++) await page.keyboard.press("Tab");
          const focused = await button("重试保存").evaluate(b => {
            const style = getComputedStyle(b);
            const gap = parseFloat(getComputedStyle(b.parentElement).gap);
            const clearance = gap - parseFloat(style.outlineOffset) - parseFloat(style.outlineWidth);
            return b.matches(":focus-visible") && style.outlineStyle !== "none" && clearance >= 2;
          });
          if (!focused) failures.push(width + " 重试保存焦点缺失或过于靠近相邻按钮");
          await shot("retry-focus");
          await activate("取消");
          await page.waitForFunction(() => document.documentElement.dataset.palette === "pine");
          await activate("外观与主题");
          await activate("紫藤");
          await activate("应用");
          await activate("仅本次使用");
          await page.waitForFunction(() => !document.querySelector("dialog[open]") && document.documentElement.dataset.palette === "iris");
          await activate("外观与主题");
          await activate("莓果");
          await activate("应用");
          await page.evaluate(() => { window.allowSave = true; });
          await activate("重试保存");
          await page.reload();
          await page.waitForFunction(() => document.documentElement.dataset.palette === "berry");
        }
        // Populate the mock in memory. Never send setup requests to a hub.
        await page.evaluate(async () => {
          const { agents: presets, templates } = window.uxFixtures;
          presets.push({ ...presets[0], name: "ux-agy", title: "交互设计", runtime: "agy" });
          templates.push({ id: String(templates.length + 1), name: "UX 设计师", kind: "resident", agent: presets[0].name, notes: "复核桌面与手机的关键操作，记录改动前后的差异。" });
          templates.push({ id: String(templates.length + 1), name: "UX 体验团队", kind: "team", agent: presets[0].name, members: ["ux-agy"] });
        });
        await page.goto(origin + "/#/agents?tab=resident");
        await page.locator(".agent-library .library-hint").waitFor();
        await page.getByRole("heading", { name: "UX 设计师" }).waitFor();
        await shot("agents");
        await page.getByRole("tab", { name: "团队", exact: true }).click();
        await button("交给团队").waitFor();
        await shot("team");
        await activate("交给团队");
        await page.locator(".handoff textarea").fill("评审这次派活流程，检查移动端键盘和取消后的焦点。");
        await button("生成计划并执行").waitFor();
        await page.locator(".handoff-team").getByText(/交互设计/).waitFor();
        await shot("handoff");
        await page.keyboard.press("Escape");
        await page.locator(".handoff").waitFor({ state: "detached" });
        if (!await button("交给团队").evaluate(el => el === document.activeElement))
          failures.push(width + " 关闭派活后焦点丢失");
        const manage = page.getByLabel("管理UX 体验团队", { exact: true });
        if (width < 760) await manage.tap();
        else await manage.press("Enter");
        await button("编辑UX 体验团队").waitFor();
        await page.keyboard.press("Escape");
        await button("编辑UX 体验团队").waitFor({ state: "hidden" });
        // Hold the mock request open, then simulate a lost response and retry.
        await page.evaluate(async () => {
          const { api, ApiError } = await import("/src/api.ts");
          api.nodes = async () => { throw new Error("模拟节点加载失败"); };
          window.attempts = [];
          api.createTask = (body, key) => {
            window.attempts.push({ body, key });
            return new Promise((_, reject) => { window.failAttempt = () => reject(window.attempts.length === 1 ? new ApiError(409, "pending") : new Error("模拟网络中断")); });
          };
        });
        await activate("交给团队");
        if (!(await page.locator(".handoff textarea").inputValue()).startsWith("评审这次")) failures.push(width + " Esc 后未保留团队草稿");
        await page.locator(".handoff textarea").fill("模拟派活，验证重复提交");
        const goal = page.locator(".handoff textarea");
        await goal.press("Shift+Enter");
        await goal.dispatchEvent("keydown", { key: "Enter", isComposing: true });
        if (!(await goal.inputValue()).endsWith("\n") || await page.evaluate(() => window.attempts.length))
          failures.push(width + " 换行或选词误提交");
        await goal.press("Enter");
        await goal.press("Control+Enter");
        await page.keyboard.press("Escape");
        if (!await button("创建中…").isDisabled()) failures.push(width + " 提交中按钮仍可点击");
        await page.evaluate(() => window.failAttempt());
        await page.locator(".handoff [role=alert]").filter({ hasText: "任务正在创建中" }).waitFor();
        await page.getByText("模拟节点加载失败", { exact: true }).waitFor();
        await activate("生成计划并执行");
        if (!await page.evaluate(() => window.attempts.length === 2 && window.attempts[0].key &&
            window.attempts[0].key === window.attempts[1].key && window.attempts[1].body.team_id && window.attempts[1].body.auto_start && window.attempts[1].body.team_target?.members?.length &&
            window.attempts[1].body.instruction === "模拟派活，验证重复提交")) failures.push(width + " 重试意图变化");
        await page.evaluate(() => window.failAttempt());
        await page.getByText("模拟网络中断", { exact: true }).waitFor();
        await page.locator(".handoff textarea").fill("新的派活意图");
        await activate("生成计划并执行");
        if (!await page.evaluate(() => window.attempts.length === 3 && window.attempts[2].key !== window.attempts[1].key))
          failures.push(width + " 修改目标后复用了旧请求");
        await page.evaluate(() => window.failAttempt());
        await page.getByText("模拟网络中断", { exact: true }).waitFor();
        await activate("放弃草稿");
        await page.locator(".handoff").waitFor({ state: "detached" });
        await activate("交给团队");
        if (await page.locator(".handoff textarea").inputValue()) failures.push(width + " 草稿未清空");
        await activate("取消");
        if (await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)) failures.push(width + " 页面横向溢出");
      } catch (err) {
        failures.push(width + " " + err.message.slice(0, 250));
      } finally {
        await page.close();
      }
      // Do not reuse the injected failures or mock mutations from the previous checks.
      const audit = await browser.newPage({ viewport: { width, height }, colorScheme, serviceWorkers: "block", hasTouch: width < 760 });
      await audit.addInitScript(installFixtures);
      audit.setDefaultTimeout(3000);
      // Drive the normal periodic refresh deterministically in the mock browser.
      await audit.addInitScript(() => {
        const interval = window.setInterval.bind(window);
        window.setInterval = (fn, delay, ...args) => {
          if (delay === 10000) window.addEventListener("audit-refresh", () => fn(...args));
          return interval(fn, delay, ...args);
        };
      });
      const todos = new Map();
      let attempts = 0, libraryAttempts = 0;
      await audit.route("**/*", route => {
        const url = new URL(route.request().url());
        if (url.origin === origin && route.request().method() === "GET") {
          const reply = json => route.fulfill({ json });
          if (url.pathname === "/api/knowledge") {
            if (url.searchParams.get("q") === "恢复" && ++attempts === 1)
              return route.fulfill({ status: 503, json: { error: "模拟连接中断" } });
            return reply({ last: {}, items: [{ id: "sample", title: "会话恢复", project: "示例", kind: "经验",
              body: "切换会话保留草稿。", source: "示例", state: url.searchParams.get("state"), updated: Date.now() }] });
          }
          if (url.pathname === "/api/library" && url.searchParams.get("q") === "重试样本" && ++libraryAttempts < 3)
            return route.fulfill({ status: 503, json: { error: "模拟中断" } });
          if (url.pathname === "/api/library") return reply({ items: [], total: 0, sources: [], groups: [] });
          if (url.pathname === "/api/dev/deliveries") return reply({ profiles: [], runs: [] });
          if (url.pathname === "/api/dev") return reply({ sources: [{ repo: "demo/ui", mode: "notify" }],
            events: [{ id: "sample", repo: "demo/ui", thread: "#1", kind: "issue", title: "修复连接", detail: "恢复输入", created: Date.now(), state: "notice" }] });
        }
        if (url.origin === origin && url.pathname === "/api/personal-todos") {
          if (route.request().method() === "POST") {
            const item = route.request().postDataJSON();
            todos.set(item.id, { ...item, revision: item.revision + 1, tasks: [] });
            return route.fulfill({ status: 204 });
          }
          return route.fulfill({ json: [...todos.values()] });
        }
        return url.origin === origin && !url.pathname.startsWith("/api/") ? route.continue() : route.abort();
      });
      audit.on("pageerror", e => failures.push(width + " " + e.message.slice(0, 180)));
      try { await auditPages(audit, origin, out, width, failures); }
      finally { await audit.close(); }
      if (libraryAttempts !== 3) failures.push(width + " 知识库连续失败重试请求次数 " + libraryAttempts);
      if (attempts !== 2) failures.push(width + " 知识检索首败重试请求次数 " + attempts);
    }));
    await writeFile(resolve(out, "checks.json"), JSON.stringify({ failures, checkStorage, contrast }, null, 2));
    return failures;
  } finally {
    try { await browser?.close(); }
    finally {
      server.httpServer?.closeAllConnections();
      await server.close();
    }
  }
}
