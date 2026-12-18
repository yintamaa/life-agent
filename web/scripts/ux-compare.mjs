// Replay an adopted change using today's probes on both committed UIs.
// No task worktree, patch, generated scripts or dependency installation.
import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { capture } from "./ux-check.mjs";

export const uiPaths = ["web/src", "web/index.html", "web/public", "web/package.json", "web/pnpm-lock.yaml"];
const git = (...args) => execFileSync("git", args, { encoding: "utf8" }).trim();

export async function auditRevision(root, revision, out) {
  if (!/^[a-f0-9]{40}$/.test(revision)) throw Error("无效版本");
  const snapshot = await mkdtemp(resolve(root, ".source-"));
  try {
    const archive = resolve(snapshot, "source.tar");
    git("archive", "--output", archive, revision, "--", ...uiPaths);
    execFileSync("tar", ["-xf", archive, "-C", snapshot]);
    await symlink(resolve("web/node_modules"), resolve(snapshot, "web/node_modules"));
    return await capture(out, true, resolve(snapshot, "web"), resolve(snapshot, ".vite"));
  } finally {
    await rm(snapshot, { recursive: true, force: true });
  }
}

export function compareMeasures(before, after) {
  const prior = new Map(before.map(row => [row.id, row]));
  const seen = new Set();
  const improvements = [], failed = [];
  for (const { id, value, expected } of after) {
    const old = prior.get(id);
    if (!id || !old || seen.has(id) || old.expected !== expected ||
        ![value, expected, old.value].every(Number.isFinite)) return { verdict: "incomplete" };
    seen.add(id);
    if (value !== expected) failed.push(id);
    else if (old.value !== expected) improvements.push({ id, before: old.value, after: value });
  }
  if (!seen.size || seen.size !== before.length) return { verdict: "incomplete" };
  return { verdict: failed.length ? "failed" : improvements.length ? "improved" : "unchanged", improvements, failed };
}

export async function compareReports(before, after) {
  const read = async (dir, name) => JSON.parse(await readFile(resolve(dir, name + ".json"), "utf8"));
  const results = {};
  for (const width of [1366, 390]) {
    const measures = dir => read(dir, width + "-measures");
    const flows = dir => read(dir, width + "-flows");
    const old = await flows(before), next = await flows(after);
    const coverage = old.length && old.length === next.length && old.every((row, i) => row.name === next[i].name);
    results[width] = !coverage ? { verdict: "incomplete" } : next.some(row => !row.passed)
      ? { verdict: "failed" } : compareMeasures(await measures(before), await measures(after));
  }
  const failures = (await read(after, "checks")).failures;
  const verdicts = Object.values(results).map(r => r.verdict);
  const verdict = failures.length || verdicts.includes("failed") ? "failed" :
    verdicts.includes("incomplete") ? "incomplete" : verdicts.includes("improved") ? "improved" : "unchanged";
  return { verdict, results };
}

// Replay only the last UI commit if it records an adoption on the first-parent chain.
export async function replay(root, head, out) {
  const revision = git("log", "-1", "--first-parent", "--format=%H", head, "--", ...uiPaths);
  if (!revision) return;
  const hashes = [...git("show", "-s", "--format=%B", revision).matchAll(/^UX-Candidate: ([a-f0-9]{64})$/gm)].map(m => m[1]);
  if (!hashes.length) return;
  const base = git("rev-parse", revision + "^1");
  if (git("diff", "--name-only", base, head, "--", "web/package.json", "web/pnpm-lock.yaml")) return;
  const before = resolve(out, "before");
  await auditRevision(root, base, before);
  const report = { base, revision, head, hashes, ...await compareReports(before, out) };
  await writeFile(resolve(out, "comparison.json"), JSON.stringify(report, null, 2));
  return report;
}
