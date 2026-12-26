// Exercise the production Hub, private node link and browser in a disposable
// installation. CLI fixtures only support discovery. No model or native chooser.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { chmod, copyFile, mkdir, mkdtemp, readFile, realpath, rename, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { fileURLToPath } from "node:url";

const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_CORE || "playwright-core");
const exe = fileURLToPath(new URL("../../bin/lifeagent", import.meta.url));
const home = await realpath(await mkdtemp(join(tmpdir(), "ws-")));
const cwd = join(home, "a", "shop"), other = join(home, "b", "shop"), bin = join(home, "bin");
const plain = join(home, "资料 #1"), config = join(cwd, "config.yaml");
const env = { HOME: home, PATH: bin + ":/usr/bin:/bin", GIT_CONFIG_NOSYSTEM: "1" };
// Optional previous supervisor binary enables a real Hub-only upgrade,
// rollback and cold restart rehearsal without touching the installed app.
const previous = process.env.LIFEAGENT_LEGACY_BINARY;
const launch = previous ? join(bin, "workbench") : exe;
const button = (page, name) => page.getByRole("button", { name, exact: true });
let hub, browser, origin;
const read = key => fetch(origin + "/api/" + key, { redirect: "error", headers: { Connection:"close" } }).then(r => r.json());
const projects = async () => (await read("nodes"))[0].info.workspaces;
async function start() {
  hub = spawn(launch, ["-config", "config.yaml"], { cwd, env, stdio: "ignore" });
  await once(hub, "spawn");
  for (let i = 0; ; i++) {
    assert(hub.exitCode === null && i < 160, "isolated Hub unavailable");
    if (await read("nodes").then(nodes => nodes[0]?.online).catch(() => false)) return;
    await wait(60);
  }
}
async function stop() {
  if (hub?.pid && hub.exitCode === null && !hub.signalCode) {
    const exit = once(hub, "exit");
    hub.kill();
    await exit;
  }
}
try {
  for (const dir of [bin, plain, cwd, other]) await mkdir(dir, { recursive: true });
  for (const dir of [cwd, other]) {
    const git = (...args) => execFileSync("git", args, { cwd: dir, env });
    git("init", "-q");
    git("-c", "user.name=Test", "-c", "user.email=test@example.org", "commit", "--allow-empty", "-qm", "initial");
  }
  for (const name of ["codex", "claude", "agy", "t3", "traecli"]) {
    await writeFile(join(bin, name), `#!/bin/sh
case "$(basename "$0") $*" in
  "codex --version") echo 'codex-cli 0.179.0';;
  "codex login status") exit 0;;
  *) exit 1;;
esac
`, { mode: 0o700 });
  }
  execFileSync(exe, ["init", "-source"], { cwd, env });
  const socket = createServer().listen(0, "127.0.0.1");
  await once(socket, "listening");
  const host = "127.0.0.1:" + socket.address().port;
  origin = "http://" + host;
  await new Promise(done => socket.close(done));
  const original = (await readFile(config, "utf8")).replace("127.0.0.1:7788", host);
  await writeFile(config, original);
  const command = op => execFileSync(launch, ["hub",op,"-config","config.yaml"], {cwd,env,encoding:"utf8",timeout:60000});
  const status = () => JSON.parse(command("status"));
  if (previous) {
    await copyFile(previous, launch);
    await chmod(launch, 0o700);
  }
  await start();
  if (previous) {
    const old = status();
    await copyFile(exe, launch + ".next");
    await chmod(launch + ".next", 0o700);
    await rename(launch + ".next", launch);
    command("upgrade");
    assert.equal(status().node.pid,old.node.pid);
    assert.equal((await read("nodes"))[0].workspace_restart,true);
  }
  browser = await chromium.launch({ channel: "chrome" });
  const errors = [];
  async function visit(width) {
    const page = await browser.newPage({ viewport: { width, height: 820 }, isMobile: width < 600,
      hasTouch: width < 600, serviceWorkers: "block" });
    page.on("pageerror", error => errors.push(error.message));
    page.setDefaultTimeout(8000);
    await page.route("**/*", route => {
      const req = route.request(), url = new URL(req.url());
      if (url.origin === origin && (req.method() === "GET" || (req.method() === "POST" &&
          ["/api/nodes/tools", "/api/nodes/workspaces", "/api/nodes/projects"].includes(url.pathname) && req.postDataJSON().action !== "pick"))) return route.continue();
      errors.push(req.method() + " " + url.pathname);
      return route.abort();
    });
    await page.goto(origin + "/#/new");
    return page;
  }
  const page = await visit(1366);
  const box = page.getByLabel("第一条消息"), send = button(page, "发送");
  const trigger = page.locator(".model-trigger.workspace-picker"), menu = page.locator("dialog.workspace-picker");
  const add = page.locator("dialog.workspace-add");
  const draft = "保留我写好的第一条消息";
  await button(page, "运行工具，Codex").waitFor();
  await box.fill(draft);
  await trigger.click();
  await menu.getByText("当前只接入了这一个工作区。").waitFor();
  await button(menu, "添加工作区").click();
  if (!previous) await button(add, "另选本机文件夹").click();
  assert.equal(await button(add, "选择文件夹…").count(), process.platform === "darwin" ? 1 : 0);
  const path = add.getByLabel("项目文件夹"), name = add.getByLabel("工作区名称");
  await path.fill(other);
  await button(add, "下一步").click();
  assert.equal(await name.inputValue(), "shop-2");
  assert.equal((await projects()).length, 1);
  await button(add, "上一步").click();
  await button(add, "取消").click();
  assert.equal(await box.inputValue(), draft);
  assert(await send.isEnabled());
  await trigger.click();
  await button(menu, "添加工作区").click();
  if (!previous) await button(add, "另选本机文件夹").click();
  await path.fill("/");
  await path.press("Enter");
  await add.getByText(/不能选择主目录或根目录/).waitFor();
  await path.fill(other);
  await path.press("Enter");
  await name.fill("shop");
  const confirm = previous ? "保存，重启后生效" : "确认添加";
  await button(add, confirm).click();
  await add.getByText(/已存在同名工作区/).waitFor();
  await name.fill("shop-2");
  await button(add, confirm).click();
  if (previous) {
    await page.getByText(/工作区已保存/).waitFor();
    assert.match(await trigger.textContent(), /shop-2.*待重启/);
    assert(await send.isDisabled());
    assert.equal((await projects()).length, 1);
    assert.deepEqual((await read("nodes"))[0].pending_workspaces.map(w=>w.name),["shop-2"]);
    const node = status().node.pid;
    command("rollback");
    assert.equal((await projects()).length,1);
    command("upgrade");
    assert.equal(status().node.pid,node);
    await page.reload();
    await page.getByText(/工作区已保存/).waitFor();
    assert.equal(await box.inputValue(), draft);
    assert(await send.isDisabled());
    await stop();
    await start();
    assert.equal((await projects()).length, 2);
    await button(page.locator(".workspace-notice"), "刷新列表").click();
    console.log("Hub replaced and rolled back with original executor. Draft activated on full restart.");
  }
  await button(page, "运行工具，选择工具").waitFor();
  assert.match(await trigger.textContent(), /shop-2.*独立副本/);
  assert(await send.isDisabled());
  assert.equal(await box.inputValue(), draft);

  await page.getByRole("link", { name: "AI 工具与项目", exact: true }).click();
  await button(page, "添加工作区").click();
  await button(add, "另选本机文件夹").click();
  await path.fill(plain);
  await button(add, "下一步").click();
  await add.getByText(/独立副本需要有提交的 Git 根目录/).waitFor();
  await add.getByRole("radio", { name: /原目录/ }).check();
  await button(add, "下一步").click();
  assert.equal(await name.inputValue(), "资料 #1");
  await button(add, "确认添加").click();
  await page.getByRole("heading", { name: "local / 资料 #1" }).waitFor();
  await button(page, "返回新会话").click();
  await button(page, "运行工具，选择工具").waitFor();
  assert.equal(await box.inputValue(), draft);
  assert.match(await trigger.textContent(), /shop-2/);

  await button(page, "运行工具，选择工具").click();
  await page.getByRole("option", { name: "Codex / 在此项目启用" }).click();
  await button(page, "运行工具，Codex").waitFor();
  assert(await send.isEnabled());
  await page.reload();
  await button(page, "运行工具，Codex").waitFor();
  assert.equal(await box.inputValue(), draft);
  assert.match(await trigger.textContent(), /shop-2/);
  assert.equal((await read("tasks")).length, 0);

  await page.close();
  await stop();
  await start();
  assert.equal(await readFile(config, "utf8"), original);
  assert.deepEqual((await projects()).map(w => [w.name, w.path, w.worktree]), [
    ["shop", cwd, true], ["shop-2", other, true], ["资料 #1", plain, false],
  ]);
  for (const width of [1366, 390, 320]) {
    const p = await visit(width);
    const pick = p.locator(".model-trigger.workspace-picker");
    const options = p.locator("dialog.workspace-picker");
    const text = p.getByLabel("第一条消息");
    await button(p, "节点 / 工作区，local / shop · 独立副本").waitFor();
    await text.fill(draft);
    assert(await button(p, "发送").isEnabled());
    for (const [name, folder] of [["shop-2", other], ["资料 #1", plain], ["shop", cwd]]) {
      await pick.click();
      const option = options.getByRole("option", { name: name + " / local", exact: true });
      assert((await option.textContent()).includes(folder));
      await option.click();
      assert.equal(await text.inputValue(), draft);
      assert.equal(await button(p, "发送").isEnabled(), folder !== plain);
    }
    await pick.click();
    await options.getByRole("option", { name: "shop-2 / local", exact: true }).click();
    await text.fill("");
    await p.reload();
    await button(p, "节点 / 工作区，local / shop-2 · 独立副本").waitFor();
    assert.equal(await text.inputValue(), "");
    assert(await button(p, "发送").isDisabled());
    await p.close();
  }
  assert.deepEqual(errors, []);
  assert.equal((await read("tasks")).length, 0);
  console.log("Workspace registration, retry, project grants, draft restoration, restart and explicit selection passed.");
} finally {
  await browser?.close();
  await stop();
  await rm(home, { recursive: true, force: true });
}
