// Run after make build. Only use a fresh local Hub, with no projects, grants or invitations.
import assert from "node:assert/strict";
import { checkPairingStates } from "./pairing-states.mjs";
import { checkLanguage, checkLanguagePosition } from "./ux-language.mjs";
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";

const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_CORE || "playwright-core");
const root = fileURLToPath(new URL("../../", import.meta.url));
const config = await readFile(join(root, "config.example.yaml"), "utf8");
const socket = createServer().listen(0, "127.0.0.1");
await once(socket, "listening");
const host = "127.0.0.1:" + socket.address().port;
const origin = "http://" + host;
socket.close();
const cwd = await mkdtemp(join(tmpdir(), "desk-pair-"));
const failures = [];
let hub, browser;
try {
  await writeFile(join(cwd, "config.yaml"), config.replace("127.0.0.1:7788", host));
  // Fresh Hubs now start both private listeners automatically. Use an
  // unpaired, single-address fixture to keep this browser test on loopback.
  await mkdir(join(cwd, "data"), {mode:0o700});
  await writeFile(join(cwd, "data", "hub-pairing.json"), JSON.stringify({
    Seed:randomBytes(32).toString("base64"), Peers:{}, LANHost:"192.0.2.1",
  }), {mode:0o600});
  hub = spawn(join(root, "bin/lifeagent"), ["-config", "config.yaml"], {
    cwd, env: { HOME: cwd, LIFEAGENT_NO_OPEN: "1" }, stdio: "ignore",
  });
  await once(hub, "spawn");
  for (let i = 0; ; i++) {
    assert(hub.exitCode === null && i < 100, "isolated Hub unavailable");
    if (await fetch(origin + "/api/device/info").then(r => r.json()).then(info => info.pairing).catch(() => false)) break;
    await delay(60);
  }
  browser = await chromium.launch({ channel: "chrome" });
  const context = await browser.newContext({ serviceWorkers: "block" });
  context.setDefaultTimeout(5000);
  context.on("page", p => p.on("pageerror", e => failures.push(e.message)));
  let panelReads = 0;
  await context.route("**/*", route => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin !== origin || request.method() !== "GET") {
      failures.push(request.method() + " " + url.pathname);
      return route.abort();
    }
    if (url.pathname === "/api/pairing") panelReads++;
    if (url.pathname === "/api/tasks/example") return route.fulfill({ json: {
      id: "example", title: "较长的任务标题".repeat(12), node: "local", workspace: "sample",
      runtime: "codex", status: "idle", session_id: "test",
    }});
    if (url.pathname === "/api/tasks/example/events") return route.fulfill({ json: [] });
    return route.continue();
  });
  const page = await context.newPage();
  const link = page.locator(".desk-pair:visible");
  async function checkLink(label) {
    await link.waitFor();
    assert.equal(await link.innerText(), "设备配对");
    const result = await link.evaluate(a => {
      const r = a.getBoundingClientRect();
      const covers = (x,y) => a.contains(document.elementFromPoint(x,y));
      const row = a.closest("header,.agent-panel-bar") || document.querySelector(".task-head");
      const obstructed = [...row.querySelectorAll("a,button")].some(el => {
        const box = el.getBoundingClientRect();
        return box.width && !el.contains(document.elementFromPoint(box.x + box.width/2, box.y + box.height/2));
      });
      const toggle = a.parentElement.querySelector(".language-toggle").getBoundingClientRect();
      return { top: r.top, gap: toggle.left - r.right, height: r.height, obstructed,
        clickable: [r.left+4, r.left+r.width/2, r.right-4].every(x => covers(x, r.top+r.height/2)) };
    });
    assert(result.top >= 0 && result.top < 55 && result.gap >= 0 && result.gap <= 10 &&
      result.height >= 36 && result.clickable && !result.obstructed, label + " " + JSON.stringify(result));
  }
  for (const width of [1440, 1024, 761, 390, 320]) {
    await page.setViewportSize({ width, height: 720 });
    await page.emulateMedia({ colorScheme: width === 761 ? "dark" : "light" });
    for (const ui of ["?ui=2", ""]) {
      for (const route of ["today", "xiaoci", "personal", "messages", "agents", "memory", "dev", "settings",
        "settings?setup=phone", "new", "session?id=example", "session?id=x:local:example", "today?agent=example"]) {
        const url = origin + "/" + ui + "#/" + route;
        await page.goto(url);
        const screen = { today: ".home", xiaoci: ".assistant", personal: ".pt-list", messages: ".messages-page",
          agents: ".agents-page", memory: ".memory-page", dev: ".studio:not(.memory-page)",
          settings: ".settings-page", new: ".new-session" };
        await page.locator(route.includes("example") ? ".task-head" : screen[route.split("?")[0]]).waitFor();
        const description = [width, ui, route].join(" ");
        await checkLink(description);
        await checkLanguagePosition(page, description);
        await page.getByRole("button", { name: "Switch to English" }).click();
        await page.getByRole("button", { name: "切换到中文" }).waitFor();
        await checkLanguagePosition(page, description + " en");
        if (route === "memory" && width <= 760) {
          const tabs = page.locator(".memory-page .page-head .tabs");
          await tabs.getByRole("button", { name: "Archived", exact: true }).click();
          const usable = await tabs.evaluate(row => {
            const bounds = row.getBoundingClientRect();
            const buttons = [...row.querySelectorAll("button")];
            return buttons.length === 4 && buttons.every(button => {
              const box = button.getBoundingClientRect();
              return box.height >= 44 && box.left >= bounds.left && box.right <= bounds.right &&
                button.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2));
            });
          });
          assert(usable, description + " memory tabs must stay visible after opening the archive");
          await tabs.getByRole("button", { name: "Active", exact: true }).click();
        }
        await page.getByRole("button", { name: "切换到中文" }).click();
        if (route === "today") {
          const start = await page.locator(".setup-start").boundingBox();
          const hero = await page.locator(".desk-landscape").boundingBox();
          const actions = await page.locator(".desk-actions:visible").boundingBox();
          assert(Math.abs(start.x - hero.x) < 1 && Math.abs(start.width - hero.width) < 1, width + " 首次接入卡片错位");
          assert(Math.abs(actions.x + actions.width - hero.x - hero.width) < 1, width + " 配对与语言入口错位");
        }
      }
    }
  }
  assert.equal(panelReads, 0, "navigating the desk should never read invitations");
  for (const width of [1440, 761, 390, 320]) {
    await page.setViewportSize({ width, height: 700 });
    await page.goto(origin + "/#/settings");
    const search = page.getByRole("textbox", { name: "搜索设置" });
    await search.fill("静音");
    const rule = page.locator(".pref-index a").filter({ hasText: "静音会话" });
    await rule.waitFor();
    assert.equal(await page.locator(".pref-index a").count(), 1);
    assert.equal(await page.locator(".cfg-form").count(), 0);
    await search.press("Enter");
    assert.equal(await page.locator(".cfg-match label").innerText(), "静音会话");
    const vip = page.getByLabel("重要联系人", { exact:true });
    await vip.fill("浏览器未保存的测试草稿");
    await page.getByRole("button", { name:"返回设置" }).click();
    await rule.waitFor();
    assert.equal(await search.inputValue(), "静音");
    assert(await rule.evaluate(a => a === document.activeElement));
    assert.match(await rule.innerText(), /未保存/);
    await search.fill("审批");
    await page.locator(".pref-index a[href$='=node']").click();
    await page.locator(".cfg-form").waitFor();
    assert.equal(await page.locator(".cfg-form footer").count(), 0);
    assert(await page.locator(".settings-page").evaluate(el => el.scrollWidth <= el.clientWidth));
    await page.goBack();
    await search.fill("静音");
    await rule.click();
    assert.equal(await vip.inputValue(), "浏览器未保存的测试草稿");
    await page.getByRole("button", { name: "撤销", exact:true }).click();
    assert.equal(await page.locator(".cfg-form footer").count(), 0);
    await page.getByRole("button", { name:"返回设置" }).click();
    await search.fill("");
  }
  assert.equal(panelReads, 0, "settings should not read pairing invitations");
  await page.setViewportSize({ width: 1024, height: 640 });
  await page.goto(origin + "/#/new");
  const draft = page.getByLabel("第一条消息");
  await draft.fill("未发送的第一条消息");
  const header = page.locator(".new-session > header");
  await header.locator(".desk-pair").waitFor();
  assert(await header.evaluate(row => {
    const clear = row.querySelector(".clear-draft").getBoundingClientRect();
    const pair = row.querySelector(".desk-pair").getBoundingClientRect();
    return Math.abs(pair.left - clear.right - parseFloat(getComputedStyle(row).columnGap)) < 1;
  }), "清空草稿与配对应在同一操作组");
  await header.getByRole("button", { name: "返回", exact: true }).focus();
  await page.keyboard.press("Tab");
  assert(await header.getByRole("button", { name: "清空草稿" }).evaluate(button => document.activeElement === button));
  await page.keyboard.press("Tab");
  assert(await link.evaluate(a => document.activeElement === a));
  const count = context.pages().length;
  await page.keyboard.press("Enter");
  const toolbar = page.locator(".settings-heading");
  const panel = page.locator("main .settings-page .pairing-settings");
  await panel.locator("#generate").waitFor();
  assert.equal(context.pages().length, count);
  assert.equal(new URL(page.url()).hash, "#/settings?section=pairing");
  assert.equal(await page.locator("iframe, dialog[open], .desk-pair:visible").count(), 0);
  assert.equal(await page.locator(".sidebar .nav-row[aria-current=page]").innerText(), "设置");
  assert.equal(await toolbar.locator(".settings-return").innerText(), "返回新会话");
  assert.equal(await panel.locator("#qr").getAttribute("src"), null);
  assert.equal(await panel.locator("#host-tab").getAttribute("aria-current"), "page");
  for (const width of [1440, 761, 390, 320]) {
    await page.setViewportSize({ width, height: 560 });
    await page.emulateMedia({ colorScheme: width === 390 ? "dark" : "light" });
    await page.locator(".settings-page").evaluate(el => el.scrollTop = el.scrollHeight);
    assert(await toolbar.locator(".settings-return").isVisible());
    assert(await page.locator(".settings-page").evaluate(el => el.scrollWidth <= el.clientWidth));
    await toolbar.getByRole("button", { name: "Switch to English" }).click();
    await panel.locator("#generate").filter({hasText:"Generate pairing code"}).waitFor();
    assert.equal(await panel.locator("#generate").innerText(), "Generate pairing code");
    assert.equal(await panel.locator("#qr").getAttribute("src"), null);
    assert(await page.locator(".settings-page").evaluate(el => el.scrollWidth <= el.clientWidth), "English panel " + width);
    await toolbar.getByRole("button", { name: "切换到中文" }).click();
    await panel.locator("#generate").filter({hasText:"生成配对码"}).waitFor();
  }
  const label = await panel.locator("#identity").innerText();
  assert.match(label, /^Hub 标识 [a-f0-9]{10}$/);
  // The pending confirmation is a browser fixture. No invitation or grant
  // exists on the Hub, and the context guard rejects all writes.
  await page.route("**/api/pairing", async route => {
    if (route.request().method() !== "GET") return route.fallback();
    const response = await route.fetch();
    const data = await response.json();
    data.Requests = [{ Key: "mock", Name: "今天", Mobile: true, Path: "relay", Until: new Date(Date.now() + 90000).toISOString() }];
    return route.fulfill({ response, json: data });
  });
  const digits = await panel.getByLabel("输入手机显示的 8 位确认数字").elementHandle();
  await digits.fill("0123");
  const grant = panel.locator("#requests input[type=checkbox]");
  assert.equal(await grant.isChecked(), false);
  await grant.check();
  await toolbar.locator(".language-toggle").click();
  await panel.getByRole("heading", { name: "Pair with 今天" }).waitFor();
  assert.equal(await panel.getByLabel("Enter the 8 digits on your phone").inputValue(), "0123");
  assert.match(await panel.locator("#requests .remaining").innerText(), /Confirm within \d+:\d\d/);
  assert.match(await panel.locator("#requests p").innerText(), /Public relay/);
  assert(await grant.isChecked());
  await toolbar.locator(".language-toggle").click();
  assert(await digits.evaluate(el => el.isConnected));
  assert.equal(await digits.inputValue(), "0123");
  assert(await grant.isChecked());
  await grant.uncheck();
  await page.unroute("**/api/pairing");
  // Two saved Hubs may share both a computer name and a relay. Cancel
  // each confirmation without granting or switching any real devices.
  const ids = ["a".repeat(64), "b".repeat(64)];
  await page.route("**/api/this-node", async route => {
    const req = route.request();
    if (req.method() !== "GET" && req.postDataJSON().Op !== "browse") return route.fallback();
    const response = await context.request.get(req.url(), { headers:{"X-Lifeagent-Admin":"1"} });
    const data = await response.json();
    data.Nearby = [{ ID:"moki-abcdef123456abcdef123456", Label:"ABCDEF", Path:"lan", Address:"https://192.168.1.8:32160" }];
    data.Peers = ids.map(ID => ({ID, Name: "工作电脑", Address: "https://relay.example.org", Relay: true}));
    return route.fulfill({ response, json: data });
  });
  await panel.locator("#node-tab").click();
  await panel.locator("#digits").waitFor();
  await panel.locator("#found").getByText("小刺 ABCDEF · 局域网").waitFor();
  await panel.locator("#digits").fill("CODE");
  await toolbar.locator(".language-toggle").click();
  assert.equal(await panel.locator("#digits").inputValue(), "CODE");
  assert.equal(await panel.locator("#digits").getAttribute("placeholder"), "12-character code, 9 digits or invitation");
  assert.equal(await panel.locator("#list").getByText("工作电脑", { exact:true }).count(), 2);
  await toolbar.locator(".language-toggle").click();
  assert.equal(await panel.locator("#digits").inputValue(), "CODE");
  await panel.locator("#digits").fill("012 345 678");
  await toolbar.locator(".language-toggle").click();
  assert.match(await panel.locator("#nodeHint").innerText(), /relay/);
  await toolbar.locator(".language-toggle").click();
  assert.equal(await panel.locator("#digits").inputValue(), "012 345 678");
  await panel.locator("#digits").clear();
  for (const [i, id] of ids.entries()) {
    await page.setViewportSize({ width: i ? 1024 : 320, height: 720 });
    const identity = "Hub 标识 " + id.slice(0, 10);
    const row = panel.locator("#list .line").filter({ hasText: identity });
    const confirmation = page.waitForEvent("dialog").then(async dialog => {
      await dialog.dismiss();
      return dialog.message();
    });
    await row.getByRole("button", { name: "连接", exact: true }).click();
    assert((await confirmation).includes(identity));
    assert(await page.locator(".settings-page").evaluate(el => el.scrollWidth <= el.clientWidth));
  }
  assert.equal(new URL(page.url()).hash, "#/settings?section=pairing&node=1");
  await toolbar.locator(".settings-return").click();
  await panel.waitFor({state:"detached"});
  assert.equal(context.pages().length, count);
  assert.equal(new URL(page.url()).hash, "#/new");
  assert.equal(await draft.inputValue(), "未发送的第一条消息");
  assert(await link.evaluate(a => document.activeElement === a));
  await page.getByText("电脑已连接，请先添加工作区。", { exact: false }).waitFor();
  assert.equal(await page.getByRole("button", { name: "重新连接" }).count(), 0);
  await page.getByRole("button", { name: "刷新列表" }).click();
  assert.equal(await draft.inputValue(), "未发送的第一条消息");
  await page.getByRole("link", { name: "AI 工具与项目", exact: true }).click();
  await page.getByRole("button", { name: "返回新会话" }).click();
  await draft.waitFor();
  assert.equal(await draft.inputValue(), "未发送的第一条消息");
  for (const [route, field] of [["new", "第一条消息"], ["personal", "新待办"]]) {
    await page.goto(origin + "/#/" + route);
    const text = page.getByLabel(field, { exact:true });
    await text.fill("去设置后要保留的文字");
    await page.locator(".sidebar .nav-row").filter({ hasText:"设置" }).click();
    await page.locator(".pref-index a[href$='=general']").click();
    await page.locator(".settings-return").click();
    await page.locator(".settings-up").click();
    await text.waitFor();
    assert.equal(await text.inputValue(), "去设置后要保留的文字");
  }
  await page.goto(origin + "/#/settings");
  await page.locator(".settings-page").evaluate(el => el.scrollTop = el.scrollHeight);
  await checkLink("scrolled settings");
  for (const [route, selector] of [["settings", ".pref-index"], ["settings?setup=phone", ".setup-check"], ["settings?setup=agent", ".setup-check"]]) {
    await page.goto(origin + "/#/" + route);
    const trigger = page.locator(selector + " a[href='#/settings?section=pairing']");
    await trigger.scrollIntoViewIfNeeded();
    const scroll = () => page.locator(".settings-page").evaluate(el => el.scrollTop);
    const before = await scroll();
    await trigger.click();
    await panel.locator("#generate").waitFor();
    assert.equal(context.pages().length, count);
    await page.goBack();
    await panel.waitFor({state:"detached"});
    assert.equal(new URL(page.url()).hash, "#/" + route);
    await trigger.waitFor();
    assert.equal(await scroll(), before);
    assert(await trigger.evaluate(el => el === document.activeElement), route + " restore focus");
  }
  for (const [route, selector] of [["session?id=example", ".session-page"], ["today?agent=example", ".agent-panel"]]) {
    await page.goto(origin + "/#/" + route);
    const thread = page.locator(selector);
    const composer = await thread.locator("textarea").first().elementHandle();
    await composer.fill("未发送的会话草稿");
    await thread.locator(".desk-pair").click();
    await panel.locator("#generate").waitFor();
    assert.equal(context.pages().length, count);
    assert.equal(await thread.count(), 0);
    await toolbar.locator(".settings-return").click();
    await thread.waitFor();
    assert(await composer.evaluate(el => el.isConnected));
    assert.equal(await composer.inputValue(), "未发送的会话草稿");
    assert(await thread.locator(".desk-pair").evaluate(el => el === document.activeElement));
  }
  await page.route("**/api/pairing", route => route.fulfill({ status:503, body:"offline" }), { times:1 });
  await page.goto(origin + "/#/settings?section=pairing");
  await panel.locator("#retry").click();
  await panel.locator("#generate").waitFor();
  await page.locator(".sidebar .nav-row").filter({hasText:"待办"}).click();
  await page.locator(".pt-list").waitFor();
  await page.goBack();
  await panel.locator("#generate").waitFor();
  await toolbar.locator(".settings-return").click();
  await page.locator(".pref-index").waitFor();
  const state = await fetch(origin + "/api/pairing", {headers: {"X-Lifeagent-Admin":"1"}}).then(r => r.json());
  assert.equal(label, "Hub 标识 " + state.ShortID);
  assert(!state.Network.Code && !state.Network.Host && !state.Requests?.length && !state.Peers?.length);
  await checkLanguage(context, origin);
  for (const type of ["android", "ios", "forwarded"]) {
    const other = await context.newPage();
    // WKWebView reads counts over its native port. An empty port would
    // simulate an outage and push the settings header below a retry banner.
    if (type !== "forwarded") await other.addInitScript(ios => {
      window.LifeAgentPair = {
        ios,
        async postMessage(raw) {
          const {id, path, method} = JSON.parse(raw);
          if (!id) return;
          if (method !== "GET" || !path.startsWith("/api/")) throw Error("Unexpected native write");
          const response = await fetch(path);
          this.onmessage({data:JSON.stringify({id, status:response.status, body:await response.text()})});
        },
      };
    }, type === "ios");
    else await other.route("**/api/device/info", route => route.fulfill({ json: { pairing: false } }));
    await other.goto(origin + "/#/settings?setup=phone");
    await other.locator(".setup-check").first().waitFor();
    assert.equal(await other.locator("a[href='#/settings?section=pairing']").count(), 0);
    await other.setViewportSize({ width: 320, height: 700 });
    await other.getByRole("button", { name: "Switch to English" }).click();
    await checkLanguagePosition(other, type);
    assert.equal(await other.locator(".desk-recovery").count(), 0);
    assert.equal(await other.locator(".desk-pair").count(), 0);
    await other.getByRole("button", { name: "切换到中文" }).click();
    const reads = panelReads;
    await other.goto(origin + "/#/settings?section=pairing");
    await other.locator(".settings-page .settings-state").waitFor();
    assert.equal(await other.locator(".pairing-settings").count(), 0);
    assert.equal(panelReads, reads);
    await other.close();
  }
  await checkPairingStates(context, origin, state);
  assert.deepEqual(failures, []);
  console.log("Pairing entry, relay choices, clipboard fallback, keyboard return, unsent draft and client restrictions passed.");
} finally {
  await browser?.close();
  if (hub?.pid && hub.exitCode === null && hub.signalCode === null) {
    const done = once(hub, "exit");
    hub.kill();
    await done;
  }
  await rm(cwd, { recursive: true, force: true });
}
