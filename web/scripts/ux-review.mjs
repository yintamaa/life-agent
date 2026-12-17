// Local adapter for the existing team API. No external destination or credentials.
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rename, rm, symlink, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { capture } from "./ux-check.mjs";

const git = (...args) => execFileSync("git", args, { encoding: "utf8" }).trim();
const paths = ["web/src", "web/index.html", "web/public", "web/package.json", "web/pnpm-lock.yaml"];
const root = resolve("data/ux");
const stateFile = resolve(root, "review.json");
const base = "http://127.0.0.1:7788/api/";
async function api(path, options) {
  const response = await fetch(base + path, { ...options, redirect: "error", signal: AbortSignal.timeout(15000) });
  if (!response.ok) throw Error(path + " HTTP " + response.status);
  return response.json();
}
async function save(state) {
  await writeFile(stateFile + ".new", JSON.stringify(state, null, 2));
  await rename(stateFile + ".new", stateFile);
}
async function review() {
  if (git("branch", "--show-current") !== "main") return "非主线，跳过";
  const head = git("rev-parse", "HEAD");
  const state = await readFile(stateFile, "utf8").then(JSON.parse).catch(e => {
    if (e.code !== "ENOENT") throw e;
    return {};
  });
  if (state.head && !git("diff", "--name-only", state.head, head, "--", ...paths)) return "网页无变更";
  const template = (await api("templates")).find(t => t.id === process.env.UX_TEAM_ID && t.kind === "team");
  if (template?.agent !== "ux-codex" || template.members?.length !== 1 || template.members[0] !== "ux-agy") return "团队已变更，暂停";
  const agents = await api("agents");
  if (![["ux-codex", "codex"], ["ux-agy", "agy"]].every(([name, runtime]) =>
    agents.some(a => a.name === name && a.runtime === runtime && a.available))) return "团队离线，暂缓";
  if (state.team && state.task) {
    const task = await api("tasks/" + encodeURIComponent(state.task));
    if (task.team?.phase !== "done") return "前一轮未完成，暂缓";
  }
  const out = resolve(root, head);
  // Capture exactly the committed UI even when the main checkout has work in progress.
  const snapshot = await mkdtemp(resolve(root, ".source-"));
  let failures;
  try {
    const archive = resolve(snapshot, "source.tar");
    execFileSync("git", ["archive", "--output", archive, head, "--", ...paths]);
    execFileSync("tar", ["-xf", archive, "-C", snapshot]);
    await symlink(resolve("web/node_modules"), resolve(snapshot, "web/node_modules"));
    failures = await capture(out, true, resolve(snapshot, "web"));
  } finally {
    await rm(snapshot, { recursive: true, force: true });
  }
  if (git("rev-parse", "HEAD") !== head) return "截图期间版本变化，丢弃本轮";
  const changes = state.head ? git("diff", "--name-only", state.head, head, "--", ...paths) : "首次基线";
  await writeFile(resolve(out, "changes.txt"), changes);
  const instruction = [
    "只读 UX 变更评审，只讨论，不修改文件、不发布。先核对证据，必须通过 team-plan 向 ux-agy 提出自己的判断并邀请反驳，收到后回应，最多一次往返。不得调用其他角色。目标 main " + head + "。",
    "按 .agents/skills/workbench-ux/SKILL.md（若存在）走查。重点看首屏信息层级、视觉节奏、控件质感、点击后结果、恢复和手机触控。不能只核对色值。基于 Carbon 按钮层级、WAI 对话框和 Linear 视觉对齐原则，给出可复现的问题。把具体证据与假设交给 agy，请它独立提反例。",
    "使用本轮示例数据证据目录 " + out + "。先读 checks.json 和 changes.txt，再用 view_image 查看桌面和手机截图。",
    "当前工作树可能落后，请使用 git show " + head + ":web/... 查对应源码，不用当前目录代替。仅检查这次变化及相关的主路径、失败恢复和设计规范。",
    "先报实际看过的文件与画面。按影响排序给出最多三条可复现发现、验收条件和给小刺的一条下一步建议。证据不足明确列出，禁止编造通过。限 450 字。",
  ].join("\n");
  const result = await api("tasks", {
    method: "POST", headers: { "Content-Type": "application/json", "Idempotency-Key": "ux-" + template.id + "-" + head },
    body: JSON.stringify({ automatic: true, team_id: template.id, title: "UX 双人巡检 · " + head.slice(0, 8), instruction, auto_start: true }),
  });
  await save({ head, team: template.id, task: result.id, submitted: new Date().toISOString(), failures });
  return "已派发 " + head.slice(0, 8);
}
await mkdir(root, { recursive: true });
console.log(new Date().toISOString(), await review());
