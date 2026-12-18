// Keep the evidence for each implementation separately from the style verdict.
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, symlink, writeFile, readFile, lstat, realpath } from "node:fs/promises";
import { resolve } from "node:path";
import { createHash } from "node:crypto";

const controls = ["发送与回执", "会话搜索与定位", "知识检索与失败恢复", "待办与派活", "消息阅读与回复", "研发与设置"];
export function strategy(stalled, failures, pending = []) {
  if (failures.length) return { focus: "修复失败路径", mode: "regression" };
  const covered = new Set(pending.filter(c => c.typed).map(c => c.focus));
  const start = stalled % controls.length;
  const focus = [...controls.slice(start), ...controls.slice(0, start)].find(f => !covered.has(f)) ?? controls[start];
  return { focus, mode: stalled >= 2 ? "implementation" : "mixed" };
}
export function nextStreak(stalled, outcome) {
  return outcome.startsWith("已合入 ") ? 0 : stalled + 1;
}
// Leave room for the active team to finish and save its patch.
export function lowSpace({ bavail, bsize }) {
  return bavail * bsize < 2 * 1024 ** 3;
}
export function waitMs(stalled) {
  return stalled >= 6 ? 5 * 60000 : stalled >= 3 ? 2 * 60000 : 60000;
}

export async function collect(task, children, base, out) {
  if (!/^t\d{6}-[a-f0-9]{6}$/.test(task.id) || !/^[a-f0-9]{40}$/.test(base) ||
      task.agent !== "ux-codex" || task.runtime !== "codex" || task.team?.phase !== "done") return;
  const cwd = resolve("data/node/worktrees/life-agent", task.id);
  if (task.workdir !== cwd || await realpath(cwd) !== cwd) return;
  const git = (...args) => execFileSync("git", args, { cwd, encoding: "utf8", timeout: 15000, maxBuffer: 512000 });
  if (git("branch", "--show-current").trim() !== "life-agent/" + task.id) return;
  git("merge-base", "--is-ancestor", base, "HEAD");
  const paths = [...new Set([
    ...git("diff", "--no-ext-diff", "--no-renames", "--name-only", "-z", base, "--", "web/src").split("\0"),
    ...git("ls-files", "-oz", "--exclude-standard", "--", "web/src").split("\0")
  ].filter(Boolean))];
  if (!paths.length) return;
  if (paths.length > 20 || paths.some(p => !/^web\/src\/(?:[\w-]+\/)*[\w.-]+\.(tsx?|css)$/.test(p))) throw Error("候选超出前端文件范围");
  const dir = await mkdtemp(resolve("data/ux/.review-"));
  try {
    const tar = resolve(dir, "base.tar");
    execFileSync("git", ["archive", "--output", tar, base, "--", "web/src", "web/tsconfig.json", "web/vite.config.ts"]);
    execFileSync("tar", ["-xf", tar, "-C", dir]);
    const web = resolve(dir, "web");
    // Use a temporary index rooted at the trusted baseline, including new files.
    const stage = (...args) => execFileSync("git", args, { encoding: "utf8", timeout: 15000,
      env: { ...process.env, GIT_INDEX_FILE: resolve(dir, "index"), GIT_WORK_TREE: dir }, maxBuffer: 512000 });
    stage("read-tree", base);
    for (const path of paths) {
      const source = resolve(cwd, path);
      if ((await realpath(source)) !== source || !(await lstat(source)).isFile() || (await lstat(source)).size > 256000)
        throw Error("拒绝链接或过大文件");
      const dest = resolve(dir, path);
      await mkdir(resolve(dest, ".."), { recursive: true });
      await writeFile(dest, await readFile(source));
    }
    stage("add", "--", ...paths);
    const patch = stage("diff", "--cached", "--no-ext-diff", "--no-textconv", base, "--", "web/src");
    if (!patch) return;
    await writeFile(resolve(out, "candidate.patch"), patch);
    const hash = createHash("sha256").update(patch).digest("hex");
    const peerReplied = children.some(c => c.agent === "ux-agy" && c.runtime === "agy" && c.status === "idle" &&
      c.team?.round >= 2 && c.result?.trim());
    await symlink(resolve("web/node_modules"), resolve(web, "node_modules"));
    // Only run our installed compiler and the baseline config. Never run candidate scripts.
    let typed = true;
    try { execFileSync(process.execPath, ["node_modules/typescript/bin/tsc", "--noEmit"], { cwd: web, timeout: 60000 }); }
    catch (e) { typed = false; await writeFile(resolve(out, "typecheck.log"), String(e.stdout || e.message)); }
    return { paths, hash, peerReplied, typed };
  } finally { await rm(dir, { recursive: true, force: true }); }
}
