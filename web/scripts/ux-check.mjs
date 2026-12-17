// Run from the repository root. Use a clean browser and mock data only.
import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { createRequire } from "node:module";
import { createServer } from "vite";

export async function capture(out, checkStorage = true, source = resolve("web")) {
  const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_CORE || "playwright-core");
  await mkdir(out, { recursive: true });
  const server = await createServer({
    root: source, configFile: false, envFile: false,
    esbuild: { jsx: "automatic" }, define: { "import.meta.env.VITE_MOCK": '"1"' },
    server: { host: "127.0.0.1", port: 0, hmr: false, watch: null },
  });
  let browser;
  const failures = [];
  const contrast = [];
  try {
    await server.listen();
    const origin = new URL(server.resolvedUrls.local[0]).origin;
    browser = await chromium.launch({ channel: "chrome", headless: true });
    for (const [width, height, colorScheme] of [[1366, 900, "light"], [390, 844, "dark"]]) {
      const page = await browser.newPage({ viewport: { width, height }, colorScheme, serviceWorkers: "block", hasTouch: width < 760 });
      page.setDefaultTimeout(8000);
      await page.route("**/*", route => {
        const url = new URL(route.request().url());
        return url.origin === origin && !url.pathname.startsWith("/api/") ? route.continue() : route.abort();
      });
      page.on("pageerror", error => failures.push(width + " " + error.message.slice(0, 180)));
      const button = name => page.getByRole("button", { name, exact: true });
      const activate = name => width < 760 ? button(name).tap() : button(name).press("Enter");
      const shot = name => page.screenshot({ path: resolve(out, width + "-" + name + ".png"), animations: "disabled" });
      try {
        await page.goto(origin + "/#/today");
        await page.locator(".mock-tag").first().waitFor({ state: "attached" });
        await page.locator(".home-headline").filter({ hasNotText: "正在看一圈" }).waitFor();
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
        await activate("应用");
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
          const { mock } = await import("/src/mock.ts");
          const presets = mock.agents();
          presets.push({ ...presets[0], name: "ux-agy", title: "交互设计", runtime: "agy" });
          mock.saveTemplate({ name: "UX 设计师", kind: "resident", agent: presets[0].name, notes: "复核桌面与手机的关键操作，记录改动前后的差异。" });
          mock.saveTemplate({ name: "UX 体验团队", kind: "team", agent: presets[0].name, members: ["ux-agy"] });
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
        await shot("handoff");
        await page.keyboard.press("Escape");
        await page.locator(".handoff").waitFor({ state: "detached" });
        if (await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)) failures.push(width + " 页面横向溢出");
      } catch (err) {
        failures.push(width + " " + err.message.slice(0, 250));
      } finally { await page.close(); }
    }
    await writeFile(resolve(out, "checks.json"), JSON.stringify({ failures, checkStorage, contrast }, null, 2));
    return failures;
  } finally {
    await browser?.close();
    await server.close();
  }
}
