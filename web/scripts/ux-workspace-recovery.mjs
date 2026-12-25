// Production bundle + the two phone transports, with controlled node changes.
// This does not replace the Android and iOS UI tests on a paired device.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { installFixtures } from "./ux-fixtures.mjs";

function setup(platform) {
  const base = window.fetch;
  const state = window.projectTest = { mode: "one", attempts: [] };
  const git = { name: "app", path: "/src/app", worktree: true };
  const notes = { name: "notes", path: "/work/notes", worktree: false };
  const desk = { name: "desk", online: true, info: {name: "desk", runtimes: [{name:"codex"}], workspaces: [git]} };
  window.fetch = async (path, init = {}) => {
    const url = new URL(path, location.href);
    if (init.method && init.method !== "GET") {
      state.attempts.push({ path, payload: JSON.parse(init.body), id: new Headers(init.headers).get("idempotency-key") });
      return Response.json({error: "回执未确认"}, { status: 504 });
    }
    if (url.pathname === "/api/nodes") {
      if (state.mode === "fail") return Response.json({error:"读取项目失败"}, {status:500});
      if (state.mode === "empty") return Response.json([]);
      if (state.mode === "one") return Response.json([desk]);
      if (state.mode === "old") return Response.json([{...desk, local: true, workspace_access: "restart"}]);
      if (state.mode === "slow") {
        await new Promise(resolve => {state.release = resolve;});
        return Response.json([desk]);
      }
      const project = {name: "app", path: state.mode === "rename" ? "/moved/app" : "/books/app", worktree: state.mode === "mode"};
      return Response.json([{...desk, info:{...desk.info, workspaces: [git, notes, {...notes,name:"data",path:"/data"}]}},
        {name:"home", online: state.mode !== "offline", info:{name:"home", runtimes:[{name:state.mode === "tool" ? "agy" : "codex"}],
          workspaces:[project]}}]);
    }
    if (url.pathname === "/api/session/models") {
      if (state.mode === "one") await new Promise(resolve => { state.showModels = resolve; });
      return Response.json({runtime: "codex", default: "standard", can_effort: true,
        models: [{id:"standard",name:"Standard model with a long name",efforts:["low","high"]},{id:"fast",efforts:["low"]}],workspace_effort:"high"});
    }
    return base(path, init);
  };
  if (platform !== "web") window.LifeAgentPair = {
    ios: platform === "ios",
    async postMessage(raw) {
      const request = JSON.parse(raw);
      if (!request.id) return;
      const response = await window.fetch(request.path, request);
      this.onmessage({ data: JSON.stringify({id:request.id, status:response.status, body:await response.text()}) });
    },
  };
}

function checkToolbar() {
  const bar = document.querySelector(".first-tools");
  const buttons = [...bar.querySelectorAll(".model-trigger, :scope > .btn-primary")];
  const bounds = bar.getBoundingClientRect();
  const minSize = matchMedia("(pointer: coarse), (max-width: 760px)").matches ? 44 : 40;
  let left = bounds.left;
  return buttons.length === 5 && buttons.every(button => {
    const r = button.getBoundingClientRect();
    const fits = r.width >= minSize && r.height >= minSize && r.left >= left - 1 && r.right <= bounds.right + 1 &&
      Math.abs(r.top - bounds.top) < 1 && button.scrollWidth <= button.clientWidth + 1 &&
      button.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2));
    left = r.right;
    return fits;
  });
}

const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_CORE || "playwright-core");
const browser = await chromium.launch({channel:"chrome"});
const origin = "http://localhost", dist = new URL("../dist/", import.meta.url);
const button = (scope, name) => scope.getByRole("button", {name, exact:true});
try {
  for (const [platform, width] of [["web",1366],["android",320],["ios",390]]) {
    const mobile = platform !== "web";
    const client = platform === "ios" ? "LifeAgentIOS/0.4" : "LifeAgentAndroid/0.6";
    const page = await browser.newPage({viewport:{width,height:760}, isMobile:mobile, hasTouch:mobile,
      userAgent:mobile ? "Mozilla/5.0 Mobile " + client + " LifeAgentDraft/1 LifeAgentMenu/1 LifeAgentSettings/1" : undefined,
      serviceWorkers:"block", colorScheme:platform === "ios" ? "dark" : "light"});
    page.setDefaultTimeout(6000);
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
    await page.goto(origin + "/#/new");
    const draft = "这条消息在切换时不能丢";
    const trigger = page.locator("button.workspace-picker"), menu = page.locator("dialog.workspace-picker");
    const input = page.getByLabel("第一条消息"), send = button(page,"发送");
    const set = mode => page.evaluate(mode => { window.projectTest.mode = mode; }, mode);
    const dismiss = async () => {
      if (platform === "android") await page.evaluate(() => history.back());
      else if (platform === "ios") await button(menu,"关闭节点 / 工作区").click();
      else await page.keyboard.press("Escape");
      await menu.waitFor({state:"hidden"});
      assert.equal(await input.inputValue(), draft);
      assert.equal(new URL(page.url()).hash,"#/new");
    };
    const refresh = async mode => {
      if (!await menu.isVisible()) await trigger.click();
      await set(mode);
      await button(menu,"刷新列表").click();
      if (mode !== "slow") await button(menu,"刷新列表").waitFor();
    };
    await button(page,"运行工具，Codex").waitFor();
    await input.fill(draft);
    await page.waitForFunction(() => !!window.projectTest.showModels);
    const loadingHeight = await page.locator(".first-tools").evaluate(bar => bar.clientHeight);
    await page.evaluate(() => window.projectTest.showModels());
    await page.locator(".first-tools .model-trigger").nth(3).waitFor();
    assert.equal(await page.locator(".first-tools").evaluate(bar => bar.clientHeight), loadingHeight);
    for (const w of mobile ? [width] : [761, 1024, width]) {
      await page.setViewportSize({ width:w, height:760 });
      assert(await page.evaluate(checkToolbar), platform + " toolbar at " + w);
    }
    await trigger.click();
    await menu.getByText("当前只接入了这一个工作区。").waitFor();
    assert(await button(menu,"添加工作区").isDisabled());
    if (!mobile) {
      await refresh("old");
      await menu.getByText(/请在执行电脑上更新节点/).waitFor();
      assert(await button(menu,"添加工作区").isDisabled());
    }
    await refresh("multiple");
    const search = menu.getByRole("searchbox");
    if (mobile) await page.setViewportSize({ width, height:360 });
    await search.fill("home books");
    const item = menu.getByRole("option", { name:"app / home" });
    await item.waitFor();
    assert.equal(await menu.getByRole("option").count(),1);
    assert.match(await item.textContent(), /原目录.*\/books\/app/);
    assert(await item.evaluate(option => {
      const project = document.createRange();
      project.selectNodeContents(option.querySelector("span").firstChild);
      const name = project.getBoundingClientRect(), computer = option.querySelector("small").getBoundingClientRect();
      return name.top < computer.bottom && computer.top < name.bottom;
    }), platform + " project and computer share the first line of a workspace option");
    await page.waitForFunction(() => {
      const el = document.querySelector("dialog.workspace-picker");
      return el && el.scrollWidth <= el.clientWidth && el.getBoundingClientRect().bottom <= innerHeight+1 &&
        el.querySelector("[role=listbox]").clientHeight >= 44;
    });
    await item.click();
    assert.match(await trigger.textContent(),/app.*home.*原目录/);
    await page.locator(".first-tools .model-trigger").nth(3).waitFor();
    assert(await page.evaluate(checkToolbar), platform + " toolbar after switching workspace");
    await trigger.click();
    await dismiss();
    if (mobile) await page.setViewportSize({ width, height:760 });
    await refresh("offline");
    await menu.getByText("已离线 · home").waitFor();
    await dismiss();
    await page.getByText(/原工作区离线或位置已更改/).waitFor();
    assert(await send.isDisabled());
    for (const mode of ["rename","mode","tool","fail","multiple"]) {
      await refresh(mode);
      await dismiss();
      assert.equal(await send.isEnabled(),mode === "multiple",mode);
      if (mode === "tool") await button(page,"运行工具，选择工具").waitFor();
      if (mode === "fail") await page.getByText(/读取项目失败/).waitFor();
    }
    // A concurrent older read must never select a different computer.
    await refresh("slow");
    await page.waitForFunction(() => !!window.projectTest.release);
    await page.evaluate(() => {
      window.dispatchEvent(new CustomEvent("lifeagent:tools", {detail:{name:"home", workspaces:[
        {name:"app",path:"/books/app",worktree:false}],runtimes:[{name:"codex"}]}}));
      window.projectTest.release();
    });
    await button(menu,"刷新列表").waitFor();
    await dismiss();
    assert.match(await trigger.textContent(), /app.*home.*原目录/);
    assert.deepEqual(await page.evaluate(() => window.projectTest.attempts), []);
    for (let attempt = 1; attempt <= 2; attempt++) {
      await send.click();
      await page.getByRole("alert").filter({hasText:"回执未确认"}).waitFor();
      assert.equal(await input.inputValue(),draft);
      const attempts = await page.evaluate(() => window.projectTest.attempts);
      assert.equal(attempts.length,attempt);
      assert.equal(attempts[0].path,"/api/tasks");
      assert(attempts[0].id && attempts[0].id === attempts.at(-1).id);
      const body = attempts[0].payload;
      assert.deepEqual([body.node,body.workspace,body.runtime,body.instruction],["home","app","codex",draft]);
      assert.deepEqual(body.workspace_target,{path:"/books/app",worktree:false});
    }
    await page.reload();
    await page.getByText(/上次发送未确认/).waitFor();
    assert(await send.isDisabled());
    assert.equal(await input.inputValue(),draft);
    await refresh("multiple");
    await dismiss();
    assert(await send.isEnabled());
    for (const action of ["取消","更换工作区"]) {
      await trigger.click();
      await menu.getByRole("option",{name:"app / desk"}).click();
      const warning = page.getByRole("dialog",{name:"更换工作区"});
      await warning.getByText(/可能会重复执行/).waitFor();
      await button(warning,action).click();
      assert.equal(await input.inputValue(),draft);
      assert((await trigger.textContent()).includes(action === "取消" ? "home" : "desk"));
    }
    assert.deepEqual(await page.evaluate(() => window.projectTest.attempts), []);
    assert.deepEqual(errors,[]);
    console.log(platform, "same name, search, back, retry, stale target and no automatic send passed");
    await page.close();
  }
} finally {
  await browser.close();
}
