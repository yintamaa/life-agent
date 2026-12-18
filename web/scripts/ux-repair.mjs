import { execFileSync } from "node:child_process";
import { appendFile, mkdtemp, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { capture } from "./ux-check.mjs";

import { publish } from "./ux-style.mjs";

export function improved(before, after) {
  if (!before.length || before.length !== after.length) return false;
  let gains = 0;
  for (const [i, row] of before.entries()) {
    const next = after[i];
    if (row.name !== next.name || row.controls !== next.controls || next.unnamed > row.unnamed ||
        next.overflow > row.overflow || next.alerts.length > row.alerts.length ||
        next.small.some(label => !row.small.includes(label)) || !row.compact || !next.compact) return false;
    if (next.compact.length > row.compact.length) return false;
    if (next.compact.length < row.compact.length) gains++;
  }
  return gains >= 2;
}
export function flowIssue(before, after) {
  if (!before.length || before.length !== after.length) return "流程数量变化";
  for (const [i, flow] of before.entries()) {
    const next = after[i];
    if (flow.name !== next.name || !flow.passed || !next.passed) return flow.name + " 缺测或失败";
    if (![flow.actions, next.actions].every(n => Number.isInteger(n) && n >= 0) ||
        next.actions !== flow.actions) return flow.name + " 操作事件数变化，需复核";
  }
}

const git = (...args) => execFileSync("git", args, { encoding: "utf8" }).trim();
const css = "web/src/workspace.css";
const clean = head => git("branch", "--show-current") === "main" && git("rev-parse", "HEAD") === head && !git("status", "--porcelain");
const report = async (out, width, kind) => JSON.parse(await readFile(resolve(out, width + "-" + kind + ".json"), "utf8"));

export async function repair(base, out, rule, preview = false) {
  const head = git("rev-parse", "HEAD");
  if (git("diff", "--name-only", base, head, "--", "web")) return "网页基线变化";
  if (!preview && !clean(head)) return "工作区有改动";
  const dir = await mkdtemp(resolve("data/ux/.candidate-"));
  try {
    const archive = resolve(dir, "web.tar");
    execFileSync("git", ["archive", "--output", archive, head, "--", "web"]);
    execFileSync("tar", ["-xf", archive, "-C", dir]);
    const cwd = resolve(dir, "web");
    await symlink(resolve("web/node_modules"), resolve(cwd, "node_modules"));
    const target = resolve(dir, css);

    const original = await readFile(target, "utf8");
    if (original.includes(rule)) return "已修复";
    await appendFile(target, "\n" + rule + "\n");
    const run = args => execFileSync(process.execPath, args, { cwd, encoding: "utf8", timeout: 90000 });
    const tests = (await readdir(resolve(cwd, "tests"))).filter(f => f.endsWith(".test.mjs")).map(f => "tests/" + f);
    const log = run(["node_modules/typescript/bin/tsc", "-b"]) +
      run(["--experimental-strip-types", "--test", "--test-concurrency=1", ...tests]) +
      run(["node_modules/vite/bin/vite.js", "build"]);
    const dest = resolve(out, "after");
    if ((await capture(dest, true, cwd)).length) return "回归失败";
    await writeFile(resolve(dest, "build.log"), log);
    for (const w of [1366, 390]) {
      const issue = flowIssue(await report(out, w, "flows"), await report(dest, w, "flows"));
      if (issue) return w + " " + issue;
      const before = await report(out, w, "inventory");
      const after = await report(dest, w, "inventory");
      if (!improved(before, after)) {
        const changes = before.filter((r, i) => r.compact.length !== after[i]?.compact.length);
        return w + " 未通过尺寸或覆盖检查，偏小控件数量变化涉及 " +
          (changes.map(r => r.name).slice(0, 8).join("、") || "0 个状态");
      }
    }
    if (preview) return "预演通过";
    if (!clean(head) || await readFile(css, "utf8") !== original) return "验证期间工作区变化";
    // Apply only an exact-context addition. Git refuses local conflicts.
    const lines = original.trimEnd().split("\n");
    const added = rule.split("\n").map(line => "+" + line);
    const patch = ["--- a/" + css, "+++ b/" + css, "@@ -" + (lines.length - 2) + ",3 +" + (lines.length - 2) + "," + (4 + added.length) + " @@",
      ...lines.slice(-3).map(line => " " + line), "+", ...added, ""].join("\n");
    execFileSync("git", ["apply", "--index", "-"], { input: patch });
    git("commit", "--only", "-m", "TASK-091 UX 双人验证改版 · " + base.slice(0, 10), "--", css);
    const revision = git("rev-parse", "HEAD");
    if (clean(revision)) {
      try { await publish(resolve(cwd, "dist"), resolve("data/ux/published")); }
      catch (error) { console.error(error); return "已提交但预览更新失败 " + revision; }
    }
    return "已合入 " + revision;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
