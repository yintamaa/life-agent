// After make build, exercise the real Hub against a disposable Git checkout
// and local CLI fixtures. No user configuration, model calls or device grants.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { fileURLToPath } from "node:url";

const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_CORE || "playwright-core");
const exe = fileURLToPath(new URL("../../bin/lifeagent", import.meta.url));
const home = await mkdtemp(join(tmpdir(), "desk-source-"));
const cwd = join(home, "项目 #1"), bin = join(home, "bin"), login = join(home, "logged-in");
const env = { HOME: home, PATH: bin + ":/usr/bin:/bin", GIT_CONFIG_NOSYSTEM: "1" };
let hub, browser;
try {
  await mkdir(cwd);
  await mkdir(bin);
  execFileSync("git", ["init", "-q"], { cwd, env });
  execFileSync("git", ["-c", "user.name=Test", "-c", "user.email=test@example.org", "commit", "--allow-empty", "-qm", "initial"], { cwd, env });
  for (const name of ["codex", "claude", "agy", "t3", "traecli"]) {
    await writeFile(join(bin, name), `#!/bin/sh
case "$(basename "$0") $*" in
  "codex --version") echo 'codex-cli 0.179.0';;
  "codex login status") test -f "$HOME/logged-in";;
  "t3 --version") echo 't3 v0.1.11';;
  "t3 thread start --help") test -f "$HOME/logged-in" && echo '--json --wait';;
  *" --version") echo 'different tool';;
  *) exit 1;;
esac
`, { mode: 0o700 });
  }
  execFileSync(exe, ["init", "-source"], { cwd, env });
  const socket = createServer().listen(0, "127.0.0.1");
  await once(socket, "listening");
  const host = "127.0.0.1:" + socket.address().port;
  const origin = "http://" + host;
  socket.close();
  const path = join(cwd, "config.yaml");
  await writeFile(path, (await readFile(path, "utf8")).replace("127.0.0.1:7788", host));
  hub = spawn(exe, ["-config", "config.yaml"], { cwd, env, stdio: "ignore" });
  await once(hub, "spawn");
  const read = key => fetch(origin + "/api/" + key, { redirect: "error" }).then(r => r.json());
  for (let i = 0; ; i++) {
    assert(hub.exitCode === null && i < 100, "isolated Hub unavailable");
    if (await read("nodes").then(nodes => nodes[0]?.online).catch(() => false)) break;
    await wait(60);
  }
  browser = await chromium.launch({ channel: "chrome" });
  const errors = [];
  for (const width of [1366, 390, 320]) {
    const page = await browser.newPage({ viewport: { width, height: 812 }, isMobile: width < 600,
      hasTouch: width < 600, serviceWorkers: "block" });
    page.on("pageerror", error => errors.push(error.message));
    page.setDefaultTimeout(8000);
    await page.route("**/*", route => {
      const req = route.request(), url = new URL(req.url());
      if (url.origin === origin && (req.method() === "GET" ||
          (req.method() === "POST" && url.pathname === "/api/nodes/tools"))) return route.continue();
      errors.push(req.method() + " " + url.pathname);
      return route.abort();
    });
    async function recheck() {
      await page.locator(".runtime-list").waitFor();
      const probe = page.waitForResponse(r => r.url() === origin + "/api/nodes/tools" && r.request().method() === "POST");
      await page.getByRole("button", { name: "重新检查" }).click();
      assert.equal((await probe).status(), 200);
    }
    await rm(login, { force: true });
    await page.goto(origin + "/?ui=2#/settings?setup=agent");
    await recheck();
    assert.deepEqual(await read("agents"), []);
    await page.goto(origin + "/?ui=2#/agents?tab=resident");
    await page.getByRole("link", { name: "检查 AI 工具与项目" }).click();
    await page.locator(".runtime-list").waitFor();
    await page.goto(origin + "/?ui=2#/new");
    const box = page.getByLabel("第一条消息"), send = page.getByRole("button", { name: "发送", exact: true });
    await page.getByText(/无法确认 Codex 登录/).first().waitFor();
    await box.fill("登录后仍应保留");
    assert(await send.isDisabled());
    await page.getByRole("link", { name: "AI 工具与项目", exact: true }).click();
    await writeFile(login, "");
    await recheck();
    await page.getByText(/已检测到 Codex/).first().waitFor();
    await page.getByRole("button", { name: "返回新会话" }).click();
    await page.getByRole("button", { name: "运行工具，Codex", exact: true }).click();
    const menu = page.getByRole("dialog", { name: "运行工具", exact: true });
    assert.deepEqual(await menu.getByRole("option").allTextContents(), ["Codex", "T3 Code"]);
    await menu.getByRole("button", { name: "管理运行工具" }).click();
    const panel = page.getByRole("dialog", { name: "管理运行工具" });
    await panel.waitFor();
    assert.equal(await panel.getByText("检测失败").count(), 3);
    await panel.getByRole("button", { name: "关闭", exact: true }).click();
    assert.equal(await box.inputValue(), "登录后仍应保留");
    assert(await send.isEnabled());
    assert.deepEqual((await read("agents")).map(a => [a.runtime, a.can_review]), [["codex", true], ["t3", false]]);
    assert.deepEqual((await read("assistant")).runtimes, ["codex", "t3"]);
    await page.goto(origin + "/?ui=2#/agents?tab=resident");
    await page.getByRole("button", { name: "创建第一个常驻 Agent" }).click();
    const editor = page.locator("dialog.template-editor");
    const agent = editor.getByLabel("Agent 预设"), role = editor.getByLabel("在小刺团队中的职责");
    const starter = editor.getByRole("button", { name: "质量复核" });
    const save = editor.getByRole("button", { name: "保存", exact: true });
    await agent.selectOption("local-t3");
    assert(await starter.isDisabled());
    assert(await role.locator('option[value="reviewer"]').evaluate(option => option.disabled && option.matches(":disabled")));
    await agent.selectOption("local-codex");
    await starter.click();
    const notes = await editor.getByLabel("长期说明").inputValue();
    await agent.selectOption("local-t3");
    await editor.getByText(/当前预设无法执行只读复核/).waitFor();
    assert(await save.isDisabled());
    await agent.selectOption("local-codex");
    assert(await save.isEnabled());
    assert.equal(await role.inputValue(), "reviewer");
    assert.equal(await editor.getByLabel("长期说明").inputValue(), notes);
    await editor.getByRole("button", { name: "取消" }).click();
    assert.equal((await read("tasks")).length, 0);
    await page.close();
  }
  assert.deepEqual(errors, []);
  console.log("Source start, verified choices, retry, draft and no automatic send passed.");
} finally {
  await browser?.close();
  if (hub?.pid && hub.exitCode === null && !hub.signalCode) {
    const exit = once(hub, "exit");
    hub.kill();
    await exit;
  }
  await rm(home, { recursive: true, force: true });
}
