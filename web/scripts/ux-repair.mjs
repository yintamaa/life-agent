import { execFileSync } from "node:child_process";
import { appendFile, mkdtemp, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { capture } from "./ux-check.mjs";

// Never execute model output or import code from an agent worktree.
const recipes = {
  wall: [".assistant-wall button.wall-title, .assistant-wall .role-board a { display: inline-flex; align-items: center; min-height: 32px; }", /^(管理角色|已完成)/],
  ask: [".home .ask-link { min-height: 32px; }", /^· /],
  search: [".studio-find input { min-height: 32px; }", /^搜索(知识|全库)$/],
};
function vote(text) {
  const votes = [...(text || "").matchAll(/^UX_FIX=(wall|ask|search|none)\s*$/gm)];
  return votes.length === 1 ? votes[0][1] : null;
}
export function consensus(task, children) {
  const fix = vote(task.result);
  if (!Object.hasOwn(recipes, fix) || task.status !== "idle" || task.runtime !== "codex" ||
      task.agent !== "ux-codex" || task.team?.phase !== "done" || !children.length ||
      !children.every(c => c.runtime === "agy" && c.agent === "ux-agy" && c.status === "idle" && vote(c.result) === fix)) return null;
  return fix;
}
export function improved(before, after, fix) {
  if (!before.length || before.length !== after.length) return false;
  let removed = 0;
  for (const [i, row] of before.entries()) {
    const next = after[i];
    if (row.name !== next.name || row.controls !== next.controls || next.unnamed > row.unnamed ||
        next.overflow > row.overflow || next.alerts.length > row.alerts.length ||
        next.small.some(label => !row.small.includes(label) || recipes[fix][1].test(label))) return false;
    removed += row.small.filter(label => recipes[fix][1].test(label)).length;
  }
  return removed > 0;
}
const git = (...args) => execFileSync("git", args, { encoding: "utf8" }).trim();
const css = "web/src/workbench.css";
const clean = head => git("branch", "--show-current") === "main" && git("rev-parse", "HEAD") === head && !git("status", "--porcelain");
const inventory = async (out, width) => JSON.parse(await readFile(resolve(out, width + "-inventory.json"), "utf8"));

export async function repair(base, out, fix, preview = false) {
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
    const rule = recipes[fix][0];
    const original = await readFile(target, "utf8");
    if (original.includes(rule)) return "已修复";
    await appendFile(target, "\n" + rule + "\n");
    const run = args => execFileSync(process.execPath, args, { cwd, encoding: "utf8", timeout: 90000 });
    const tests = (await readdir(resolve(cwd, "tests"))).filter(f => f.endsWith(".test.mjs")).map(f => "tests/" + f);
    const log = run(["node_modules/typescript/bin/tsc", "-b"]) +
      run(["--experimental-strip-types", "--test", "--test-concurrency=1", ...tests]) +
      run(["node_modules/vite/bin/vite.js", "build"]);
    const dest = resolve(out, "after-" + fix);
    if ((await capture(dest, true, cwd)).length) return "回归失败";
    await writeFile(resolve(dest, "build.log"), log);
    for (const w of [1366, 390]) {
      if (!improved(await inventory(out, w), await inventory(dest, w), fix)) return w + " 未证实改善";
    }
    if (preview) return "预演通过";
    if (!clean(head) || await readFile(css, "utf8") !== original) return "验证期间工作区变化";
    // Apply only an exact-context addition. Git refuses local conflicts.
    const lines = original.trimEnd().split("\n");
    const patch = ["--- a/" + css, "+++ b/" + css, "@@ -" + (lines.length - 2) + ",3 +" + (lines.length - 2) + ",5 @@",
      ...lines.slice(-3).map(line => " " + line), "+", "+" + rule, ""].join("\n");
    execFileSync("git", ["apply", "--index", "-"], { input: patch });
    git("commit", "--only", "-m", "TASK-089 UX 自动修复 " + fix + " · " + base.slice(0, 10), "--", css);
    return "已合入 " + git("rev-parse", "HEAD");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
