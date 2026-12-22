// Opt-in only. Creates one real task and consumes two model turns on a trusted project.
import { RUNTIME_LABEL } from "../src/lib/task.ts";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { setTimeout as wait } from "node:timers/promises";

const [, , flag, tool, node, workspace] = process.argv;
if (flag !== "--live" || !Object.hasOwn(RUNTIME_LABEL, tool) || !node || !workspace)
  throw Error("用法 node --experimental-strip-types web/scripts/verify-native.mjs --live 运行时标识 节点名 工作区名");
const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_CORE || "playwright-core");
const title = RUNTIME_LABEL[tool];
const root = "http://127.0.0.1:7788";
const browser = await chromium.launch({ channel: "chrome" });
try {
  const page = await browser.newPage({
    viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, serviceWorkers: "block",
  });
  page.setDefaultTimeout(15000);
  const errors = [];
  page.on("response", r => { if (r.status() >= 500) errors.push(r.status()); });
  await page.goto(root + "/?ui=2#/settings?setup=agent");
  await page.locator(".setup-tools a").filter({ hasText: title }).click();
  const project = page.getByRole("button", {name: /^节点 \/ 工作区/});
  await project.click();
  await page.getByRole("option", {name: workspace + " / " + node, exact: true}).click();
  await page.getByRole("button", {name: "运行工具，" + title, exact: true}).waitFor();
  const prompt = token => "工作台接入验收。请只回复 " + token + "。不要用工具、读取或修改任何文件。";
  await page.getByLabel("第一条消息").fill(prompt("LIFE_OK"));
  const sent = page.waitForResponse(r => r.request().method() === "POST" && r.url() === root + "/api/tasks");
  await page.locator(".new-session button[aria-label=发送]").click();
  const response = await sent;
  assert.equal(response.status(), 201);
  const task = await response.json();
  assert.ok(task.id && task.runtime === tool && task.node === node && task.workspace === workspace);
  await page.waitForURL(url => url.hash === "#/session?id=" + task.id);

  async function reply(token, previous) {
    const deadline = Date.now() + 240000;
    while (Date.now() < deadline) {
      await wait(1000);
      const r = await fetch(root + "/api/tasks/" + encodeURIComponent(task.id), {
        redirect: "error", signal: AbortSignal.timeout(10000),
      });
      assert.equal(r.status, 200);
      const s = await r.json();
      if (s.status === "failed") throw Error(title + " 执行失败，请在原会话检查原因");
      if (s.status !== "idle" || s.result?.trim() === previous) continue;
      assert.ok(s.session_id && s.result?.trim() === token, "原生会话或回复不匹配");
      await page.getByText(token, { exact: true }).first().waitFor({ state: "visible" });
      return s.session_id;
    }
    throw Error("等待回复超时，请检查原会话，不自动重发");
  }

  const first = await reply("LIFE_OK");
  await page.getByLabel("继续会话").fill(prompt("SECOND_OK"));
  await page.getByLabel("继续会话").press("Enter");
  assert.ok(first === await reply("SECOND_OK", "LIFE_OK"), "原生会话发生变化");
  assert.deepEqual(errors, []);
  console.log(title, "工作台新建、真实回复、原线程追问、页面展示通过");
} finally {
  await browser.close();
}
