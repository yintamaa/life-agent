import { lead, reviewer } from "./ux-team.mjs";
// Keep the evidence for each implementation separately from the style verdict.
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, symlink, writeFile, readFile, lstat, realpath } from "node:fs/promises";
import { resolve } from "node:path";
import { createHash } from "node:crypto";

export function strategy(stalled, failures, pending = [], cycle = 1) {
  if (failures.length) return { focus: "优先恢复失败路径并检查上下游", mode: "regression" };
  // Drain old work without freezing fresh design. Always review a new design next.
  const newest = pending[0];
  const item = newest?.cycle === cycle - 1 ? newest : pending.at(-1);
  if (item && (newest.cycle === cycle - 1 || cycle % 4 !== 0))
    return { focus: "整合第 " + item.cycle + " 轮", mode: "review", item };
  return { focus: stalled ? "从全站重新判断最值得改变的体验，挑战已有结构与假设" : "全站体验探索和实现", mode: "design" };
}
export function nextStreak(stalled, outcome) {
  return outcome.startsWith("已合入 ") ? 0 : stalled + 1;
}
// Leave room for the active team to finish and save its patch.
export function lowSpace({ bavail, bsize }) {
  return bavail * bsize < 2 * 1024 ** 3;
}


export async function collect(task, children, base, out) {
  if (!/^t\d{6}-[a-f0-9]{6}$/.test(task.id) || !/^[a-f0-9]{40}$/.test(base) ||
      !lead(task) || task.team?.phase !== "done") return;
  const cwd = resolve("data/node/worktrees/life-agent", task.id);
  if (task.workdir !== cwd || await realpath(cwd) !== cwd) return;
  const git = (...args) => execFileSync("git", args, { cwd, encoding: "utf8", timeout: 15000, maxBuffer: 4194304 });
  if (git("branch", "--show-current").trim() !== "life-agent/" + task.id) return;
  git("merge-base", "--is-ancestor", base, "HEAD");
  const paths = [...new Set([
    ...git("diff", "--no-ext-diff", "--no-renames", "--name-only", "-z", base, "--", "web/src").split("\0"),
    ...git("ls-files", "-oz", "--exclude-standard", "--", "web/src").split("\0")
  ].filter(Boolean))];
  if (!paths.length) return;
  if (paths.some(p => !/^web\/src\/(?:[\w-]+\/)*[\w.-]+\.(tsx?|css)$/.test(p))) throw Error("候选超出前端文件范围");
  const dir = await mkdtemp(resolve("data/ux/.review-"));
  try {
    const tar = resolve(dir, "base.tar");
    execFileSync("git", ["archive", "--output", tar, base, "--", "web/src", "web/tsconfig.json", "web/vite.config.ts"]);
    execFileSync("tar", ["-xf", tar, "-C", dir]);
    const web = resolve(dir, "web");
    // Use a temporary index rooted at the trusted baseline, including new files.
    const stage = (...args) => execFileSync("git", args, { encoding: "utf8", timeout: 15000,
      env: { ...process.env, GIT_INDEX_FILE: resolve(dir, "index"), GIT_WORK_TREE: dir }, maxBuffer: 4194304 });
    stage("read-tree", base);
    for (const path of paths) {
      const source = resolve(cwd, path);
      const dest = resolve(dir, path);
      const info = await lstat(source).catch(error => {
        if (error.code !== "ENOENT") throw error;
      });
      if (!info) {
        await rm(dest);
        continue;
      }
      if ((await realpath(source)) !== source || !info.isFile() || info.size > 256000)
        throw Error("拒绝链接或过大文件");
      await mkdir(resolve(dest, ".."), { recursive: true });
      await writeFile(dest, await readFile(source));
    }
    stage("add", "-A", "--", ...paths);
    const patch = stage("diff", "--cached", "--no-renames", "--no-ext-diff", "--no-textconv", base, "--", "web/src");
    if (!patch) return;
    await writeFile(resolve(out, "candidate.patch"), patch);
    const hash = createHash("sha256").update(patch).digest("hex");
    const peerReplied = children.some(c => reviewer(c) && c.status === "idle" &&
      c.team?.round >= 1 && c.result?.trim());
    await symlink(resolve("web/node_modules"), resolve(web, "node_modules"));
    // Only run our installed compiler and the baseline config. Never run candidate scripts.
    let typed = true;
    try { execFileSync(process.execPath, ["node_modules/typescript/bin/tsc", "--noEmit"], { cwd: web, timeout: 60000 }); }
    catch (e) { typed = false; await writeFile(resolve(out, "typecheck.log"), String(e.stdout || e.message)); }
    return { paths, hash, peerReplied, typed };
  } finally { await rm(dir, { recursive: true, force: true }); }
}
