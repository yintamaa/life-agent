// Local adapter for the existing team API. No external destination or credentials.
import { execFileSync } from "node:child_process";
import { statfs, mkdir, mkdtemp, readFile, rename, rm, symlink, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { lowSpace, collect, strategy, nextStreak, waitMs } from "./ux-cycle.mjs";
import { history } from "./ux-history.mjs";
import { brief } from "./ux-brief.mjs";
import { approvedStyle } from "./ux-style.mjs";
import { repair } from "./ux-repair.mjs";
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
  if (state.head && !/^[0-9a-f]{40}$/.test(state.head)) throw Error("无效基准");
  const changed = !state.head || !!git("diff", "--name-only", state.head, head, "--", ...paths);
  let retry = 0;
  if (state.task && !state.outcome) {
    const url = "tasks/" + encodeURIComponent(state.task);
    const task = await api(url);
    const interrupted = ["failed", "cancelled", "canceled"].includes(task.status);
    if (!interrupted && task.team?.phase !== "done")
      return Date.now() - Date.parse(state.submitted) > 1800000 ? "前轮超过30分钟，暂停派发，检查团队任务" : "团队处理中";
    if (!changed && interrupted && !state.retry) retry = 1;
    const eligible = !interrupted && state.repair && state.team === process.env.UX_TEAM_ID;
    const children = eligible ? await api(url + "/children") : [];
    const fix = eligible && (!state.plan || state.plan.mode === "mixed") && !state.failures?.length && approvedStyle(task, children);
    const out = resolve(root, state.head, "cycle-" + (state.cycle || 0));
    await mkdir(out, { recursive: true });
    if (eligible && task.id === state.task) {
      try { state.candidate = await collect(task, children, state.head, out); }
      catch (error) { state.collectionError = true; console.error(error.message); }
    }
    let outcome = interrupted ? "任务中断" : state.collectionError ? "候选采集失败" :
      state.candidate ? (state.candidate.typed ? "交互候选待整合" : "候选类型检查失败") : "未产生补丁";
    if (fix && !changed && !state.collectionError && !state.candidate) {
      if (lowSpace(await statfs(root))) return "剩余不足 2 GiB，暂缓样式构建";
      try { outcome = await repair(state.head, out, fix); }
      catch (error) {
        console.error(error);
        outcome = "验证或合入失败，停止该项";
      }
      if (outcome === "工作区有改动" || outcome === "验证期间工作区变化") return outcome;
    } else if (changed) outcome = "网页基线变化，重新扫描";
    state.stalled = nextStreak(state.stalled || 0, outcome);
    state.lesson = JSON.stringify({ outcome, candidate: state.candidate, patch: state.candidate && resolve(out, "candidate.patch"), focus: state.plan?.focus,
      failures: state.failures, discussion: task.result?.slice(-1200) });
    state.finished = Date.now();
    state.outcome = outcome;
    state.fix = fix || null;
    await mkdir(out, { recursive: true });
    await writeFile(resolve(out, "decision-" + (state.retry || 0) + ".json"), JSON.stringify(state, null, 2));
    if (retry) state.retryPending = true;
    await save(state);
    if (!changed && !retry) return outcome;
  }
  retry = state.retryPending && !changed ? 1 : 0;
  // Every actual dispatch gets a fresh audit. Allow quiet repositories to improve too.
  if (!changed && !retry && Date.now() - (state.finished || 0) < waitMs(state.stalled || 0)) return "等待下轮";
  if (lowSpace(await statfs(root))) return "剩余不足 2 GiB，暂缓新巡检";
  const cycle = (state.cycle || 0) + 1;
  // Back off on missed integrations. A new external baseline gets an immediate audit.
  const follow = !changed || state.outcome === "已合入 " + head;
  let round = retry ? state.round || 0 : follow ? (state.round || 0) + 1 : 0;
  if (round > 2) round = 0;
  const template = (await api("templates")).find(t => t.id === process.env.UX_TEAM_ID && t.kind === "team");
  if (template?.agent !== "ux-codex" || template.members?.length !== 1 || template.members[0] !== "ux-agy") return "团队已变更，暂停";
  const agents = await api("agents");
  if (![["ux-codex", "codex"], ["ux-agy", "agy"]].every(([name, runtime]) =>
    agents.some(a => a.name === name && a.runtime === runtime && a.available))) return "团队离线，暂缓";
  const out = resolve(root, head, "cycle-" + cycle);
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
  await writeFile(resolve(out, "previous.txt"), state.lesson || "暂无上一轮结论");
  const stalled = changed && !follow ? 0 : state.stalled || 0;
  const ledger = await history(root);
  await writeFile(resolve(out, "history.json"), JSON.stringify(ledger, null, 2));
  const plan = strategy(stalled, failures, ledger.pending);
  const instruction = brief(head, out, (state.outcome || "首次扫描") + "，连续未合入 " + stalled + " 轮", plan);
  const result = await api("tasks", {
    method: "POST", headers: { "Content-Type": "application/json", "Idempotency-Key": "ux-" + template.id + "-" + head + "-" + cycle },
    body: JSON.stringify({ automatic: true, team_id: template.id, title: "UX 双人改进 · " + head.slice(0, 8), instruction, auto_start: true }),
  });
  await save({ head, cycle, plan, stalled, repair: true, retry, round, team: template.id, task: result.id, submitted: new Date().toISOString(), failures });
  return "已派发 " + head.slice(0, 8);
}
await mkdir(root, { recursive: true });
console.log(new Date().toISOString(), await review());
