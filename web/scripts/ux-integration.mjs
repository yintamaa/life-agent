import { requiresHold } from "./packages/ux-planning/index.mjs";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { dirname, relative, resolve } from "node:path";
import { evaluateJourney } from "./packages/ux-evaluation/index.mjs";
import { lead, reviewer } from "./ux-team.mjs";
import { capture } from "./ux-check.mjs";
import { compareMeasures } from "./ux-compare.mjs";
import { publish } from "./ux-style.mjs";

const git = (...args) => execFileSync("git", args, { encoding: "utf8" }).trim();
const clean = head => git("branch", "--show-current") === "main" && git("rev-parse", "HEAD") === head && !git("status", "--porcelain");
const digest = patch => createHash("sha256").update(patch).digest("hex");

export function decision(task, children, hash) {
  if (!/^[a-f0-9]{64}$/.test(hash) || !lead(task) || task.status !== "idle" || task.team?.phase !== "done" ||
      children.length !== 1 || !reviewer(children[0]) || children[0].status !== "idle" ||
      children[0].team?.round !== 1 || children[0].parent_id !== task.id) return "hold";
  const votes = [task, children[0]].map(({ result }) => {
    const lines = result?.split(/\r?\n/).filter(line => line.startsWith("UX_REVIEW="));
    if (lines?.length !== 1) return;
    return ["accept", "decline"].find(vote => lines[0] === "UX_REVIEW=" + vote + " " + hash);
  });
  return votes[0] && votes[0] === votes[1] ? votes[0] : "hold";
}

export function patchLocation(root, item) {
  if (!/^[a-f0-9]{40}$/.test(item.base) || !Number.isSafeInteger(item.cycle) || item.cycle < 1)
    throw Error("无效候选位置");
  return resolve(root, item.base, "cycle-" + item.cycle, "candidate.patch");
}

// Only accept ordinary source files emitted by collect(). Verify actual Git paths,
// not just the model's description. Never run candidate-provided build scripts.
export function patchFiles(patch, hash) {
  if (digest(patch) !== hash || !patch.length || /^(?:old mode|new mode|rename |copy |GIT binary patch|(?:new|deleted) file mode (?!100644))/m.test(patch.toString()))
    throw Error("补丁摘要或文件模式不符");
  const files = execFileSync("git", ["apply", "--no-index", "--numstat", "-z", "-"], {
    input: patch, encoding: "utf8", env: { PATH: process.env.PATH, GIT_CEILING_DIRECTORIES: dirname(process.cwd()) }
  })
    .split("\0").filter(Boolean).map(line => line.replace(/^\d+\t\d+\t/, ""));
  if (!files.length || files.some(path => !/^web\/src\/(?:[\w-]+\/)*[\w.-]+\.(tsx?|css)$/.test(path)))
    throw Error("补丁越界");
  return files;
}

// Use a disposable index so edits in the host checkout never affect planning.
export async function appliesTo(head, patch, hash, root) {
  if (!/^[a-f0-9]{40}$/.test(head)) throw Error("无效主线版本");
  patchFiles(patch, hash);
  const dir = await mkdtemp(resolve(root, ".preflight-"));
  const env = { ...process.env, GIT_INDEX_FILE: resolve(dir, "index") };
  try {
    execFileSync("git", ["read-tree", head], { env });
    try {
      execFileSync("git", ["apply", "--cached", "--check", "-"], { env, input: patch, stdio: "pipe" });
      return true;
    } catch (error) {
      if (error.status === 1) return false;
      throw error;
    }
  } finally { await rm(dir, { recursive: true, force: true }); }
}

export async function compareJourney(out, dest) {
  const read = async (dir, name) => JSON.parse(await readFile(resolve(dir, name + ".json"), "utf8"));
  if ((await read(dest, "checks")).failures.length) throw Error("浏览器回归失败");
  const report = {};
  for (const width of [1366, 390]) {
    const load = async dir => ({
      flows: await read(dir, width + "-flows"), inventory: await read(dir, width + "-inventory"),
      measures: await read(dir, width + "-measures")
    });
    const before = await load(out), after = await load(dest);
    const journey = evaluateJourney(before, after);
    const probes = compareMeasures(before.measures, after.measures);
    report[width] = { ...journey, probes };
  }
  await writeFile(resolve(dest, "journey.json"), JSON.stringify(report, null, 2));
  for (const [width, row] of Object.entries(report)) {
    if (row.issue || !["unchanged", "improved"].includes(row.probes.verdict))
      throw Error(width + " " + (row.issue || row.probes.verdict));
  }
  return report;
}

export function applySnapshot(dir, patch) {
  // Prevent Git discovering an enclosing checkout and silently filtering the paths.
  const prefix = relative(process.cwd(), dir);
  if (!prefix || prefix.startsWith("..")) throw Error("验证目录越界");
  const options = { cwd: dir, input: patch, env: { PATH: process.env.PATH,
    GIT_CEILING_DIRECTORIES: dirname(dir) } };
  execFileSync("git", ["apply", "--no-index", "-"], options);
  execFileSync("git", ["apply", "--no-index", "--reverse", "--check", "-"], options);
}

export async function verifyCandidate(head, out, item, approval) {
  if (requiresHold(item)) throw Error("设计候选缺少验证记录");
  if (approval && decision(approval.task, approval.children, item.hash) !== "accept")
    throw Error("缺少完整补丁的双人同意");
  const root = resolve("data/ux");
  const patch = await readFile(patchLocation(root, item));
  const files = patchFiles(patch, item.hash);
  const dir = await mkdtemp(resolve(root, ".verify-"));
  const dest = resolve(out, "after");
  try {
    const archive = resolve(dir, "web.tar");
    git("archive", "--output", archive, head, "--", "web");
    execFileSync("tar", ["-xf", archive, "-C", dir]);
    applySnapshot(dir, patch);
    const cwd = resolve(dir, "web");
    await symlink(resolve("web/node_modules"), resolve(cwd, "node_modules"));
    await mkdir(dest, { recursive: true });
    const run = args => execFileSync(process.execPath, args, { cwd, encoding: "utf8", timeout: 90000,
      env: { PATH: process.env.PATH, HOME: dir, TMPDIR: dir, CI: "true" } });
    const tests = (await readdir(resolve(cwd, "tests"))).filter(f => f.endsWith(".test.mjs")).map(f => "tests/" + f);
    const log = run(["node_modules/typescript/bin/tsc", "-b"]) +
      run(["--experimental-strip-types", "--test", "--test-concurrency=1", ...tests]) +
      run(["node_modules/vite/bin/vite.js", "build"]);
    const touch = execFileSync(process.execPath, ["scripts/ux-desk.mjs"], {
      cwd, encoding: "utf8", timeout: 120000,
      env: { PATH: process.env.PATH, HOME: dir, TMPDIR: dir, CI: "true", PLAYWRIGHT_CORE: process.env.PLAYWRIGHT_CORE }
    });
    await writeFile(resolve(dest, "build.log"), log + touch);
    await capture(dest, true, cwd, resolve(dir, ".vite"));
    await compareJourney(out, dest);
    if (!approval) return "预演通过";
    if (decision(approval.task, approval.children, item.hash) !== "accept" || !clean(head))
      throw Error("团队结论或主线变化");
    // Stage only the verified bytes. A concurrent unstaged edit must not enter this commit.
    execFileSync("git", ["apply", "--index", "-"], { input: patch });
    const staged = git("diff", "--cached", "--name-only", "--no-renames", "-z").split("\0").filter(Boolean);
    if (staged.length !== files.length || !staged.every(path => files.includes(path)))
      throw Error("暂存区变化，停止提交");
    git("commit", "-m", "TASK-102 双人评审合入 UX 第 " + item.cycle + " 轮",
      "-m", "UX-Candidate: " + item.hash);
    const revision = git("rev-parse", "HEAD");
    if (!clean(revision) || git("rev-parse", revision + "^") !== head) return "已提交但预览待更新 " + revision;
    try { await publish(resolve(cwd, "dist"), resolve(root, "published")); }
    catch (error) { console.error(error); return "已提交但预览更新失败 " + revision; }
    return "已合入 " + revision;
  } finally { await rm(dir, { recursive: true, force: true }); }
}
