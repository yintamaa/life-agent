import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { lowSpace, collect, nextStreak, strategy } from "../scripts/ux-cycle.mjs";

test("reserve 2 GiB of available disk blocks before new captures", () => {
  assert.equal(lowSpace({ bavail: 524287, bsize: 4096 }), true);
  assert.equal(lowSpace({ bavail: 524288, bsize: 4096 }), false);
});

test("review new proposals, drain older ones and still make space for redesign", () => {
  const pending = [{ cycle: 7 }, { cycle: 2 }];
  assert.equal(strategy(0, ["error"], pending, 8).mode, "regression");
  assert.equal(strategy(1, [], pending, 8).item.cycle, 7);
  assert.equal(strategy(0, [], pending, 9, [7]).item.cycle, 2);
  assert.equal(strategy(0, [], pending, 10, [7]).mode, "design");
  assert.equal(strategy(0, [], [], 9).mode, "design");
  assert.equal(nextStreak(2, "交互候选待整合"), 3);
  assert.equal(nextStreak(2, "已合入 abc"), 0);
});

test("capture tracked and new sources without staging the host checkout", async () => {
  const initial = process.cwd();
  const dir = await realpath(await mkdtemp(resolve(tmpdir(), "ux-cycle-")));
  try {
    process.chdir(dir);
    const git = (...args) => execFileSync("git", args, { encoding: "utf8" }).trim();
    git("init", "-q", "-b", "main");
    await mkdir("web/src", { recursive: true });
    await mkdir("data/ux", { recursive: true });
    await writeFile("web/src/main.ts", "export const a = 0;\n");
    await writeFile("web/vite.config.ts", "export {};\n");
    await writeFile("web/tsconfig.json", '{"include":["src"],"compilerOptions":{"types":[],"skipLibCheck":true}}');
    git("add", "web");
    git("-c", "user.name=Test", "-c", "user.email=test@example.org", "commit", "-qm", "baseline");
    const base = git("rev-parse", "HEAD");
    const id = "t261218-a0b0c0";
    const workdir = resolve("data/node/worktrees/life-agent", id);
    git("worktree", "add", "-qb", "life-agent/" + id, workdir, base);
    await symlink(resolve(initial, "node_modules"), "web/node_modules");
    const task = { id, workdir, agent: "ux-gemini", runtime: "agy", model: "gemini-4-neon-high", team: { phase: "done" } };
    await writeFile(resolve(workdir,"web/src/main.ts"), "export const a = 1;\n");
    await writeFile(resolve(workdir,"web/src/b.ts"), "export const b = 2;\n");
    assert.equal(await collect({...task, workdir: dir}, [], base, "data/ux"), undefined);
    const result = await collect(task, [], base, "data/ux");
    assert.equal(result.typed, true);
    assert.equal(result.paths.length, 2);
    assert.equal(result.peerReplied, false);
    git("apply", "--check", "data/ux/candidate.patch");
    assert.equal(git("diff", "--cached"), "");
    assert.match(await readFile("data/ux/candidate.patch", "utf8"), /export const b/);
    await writeFile(resolve(workdir,"web/src/b.ts"), "const b: number = false;");
    assert.equal((await collect(task, [], base, "data/ux")).typed, false);
    await rm(resolve(workdir, "web/src/main.ts"));
    await writeFile(resolve(workdir,"web/src/b.ts"), "export const b = 2;");
    assert.equal((await collect(task, [], base, "data/ux")).typed, true);
    assert.match(await readFile("data/ux/candidate.patch", "utf8"), /deleted file mode/);
  } finally {
    process.chdir(initial);
    await rm(dir, { recursive: true, force: true });
  }
});

test("candidate adoption requires its full hash, not a peer reply or repeated proposal", async () => {
  const { summarize } = await import("../scripts/ux-history.mjs");
  const hash = "a".repeat(64), revision = "b".repeat(40);
  const row = { candidate: { hash, peerReplied: true, typed: true }, submitted: "2026-01-01T00:00:00Z" };
  const rows = [1, 3].map(n => ({ ...row, finished: Date.parse(row.submitted) + n * 60000 }));
  const review = summarize(rows, revision + "\nUX-Candidate: " + hash.slice(0, 12));
  assert.equal(review.pending.length, 1);
  assert.equal(review.medianMinutes, 2);
  assert.equal(review.integrated.length, 0);
  assert.equal(summarize(rows, revision + "\nUX-Candidate: " + hash).integrated[0].revision, revision);
});

test("same probes must recover without losing coverage or moving targets", async () => {
  const { compareMeasures } = await import("../scripts/ux-compare.mjs");
  const lost = { id: "lostFocus", value: 1, expected: 0 };
  const fixed = { ...lost, value: 0 };
  const stable = { id: "requests", value: 3, expected: 3 };
  assert.equal(compareMeasures([lost], [fixed]).verdict, "improved");
  assert.equal(compareMeasures([fixed], [fixed]).verdict, "unchanged");
  assert.equal(compareMeasures([lost, stable], [fixed, { ...stable, value: 4 }]).verdict, "failed");
  for (const sample of [[], [fixed], [fixed, fixed], [fixed, { ...stable, expected: 4 }]])
    assert.equal(compareMeasures([lost, stable], sample).verdict, "incomplete");
});

test("declined candidates leave the queue without counting as adopted", async () => {
  const { summarize } = await import("../scripts/ux-history.mjs");
  const hash = "a".repeat(64), revision = "b".repeat(40);
  const rows = [{ candidate: { hash, typed: true } }];
  const decision = revision + "\nUX-Declined: " + hash;
  const result = summarize(rows, decision);
  assert.equal(result.declined[0].declinedAt, revision);
  assert.equal(result.pending.length + result.integrated.length, 0);
  assert.equal(summarize(rows, "c".repeat(40) + "\nUX-Candidate: " + hash + "\x1e" + decision).integrated.length, 1);
});

import { due, ready, model } from "../scripts/ux-team.mjs";

test("hourly dispatch includes changed revisions and retries", () => {
  assert.ok(due({}));
  assert.equal(due({ task: "missing-time" }), false);
  for (const retryPending of [true, false]) {
    const state = { head: "old", retryPending, submitted: new Date(0).toISOString() };
    assert.equal(due(state, 3599999), false);
    assert.equal(due(state, 3600000), true);
  }
});

test("only dispatch to the configured Gemini model with a Codex reviewer", () => {
  const team = { agent: "ux-gemini", members: ["ux-codex"] };
  const agents = [{ name: team.agent, runtime: "agy", model, available: true },
    { name: team.members[0], runtime: "codex", available: true }];
  assert.ok(ready(team, agents));
  assert.equal(ready({ ...team, agent: "ux-codex" }, agents), false);
  agents[0].model = "default";
  assert.equal(ready(team, agents), false);
});

test("new policy starts with a focused prototype even with a legacy backlog", async () => {
  const { brief } = await import("../scripts/ux-brief.mjs");
  const pending = [{ cycle: 101 }, { cycle: 90 }];
  const plan = strategy(15, [], pending, 106);
  assert.equal(plan.kind, "structure");
  const describe = plan => brief("head", "out", "prior", plan);
  assert.match(describe(plan), /可点击/);
  assert.match(describe(plan), /UX_DESIGN=/);
  assert.match(describe(plan), /#\/today/);
  assert.doesNotMatch(describe(plan), /ui=2/);
  assert.equal(strategy(0, [], pending, 107, [106]).item.cycle, 90);
  assert.equal(strategy(0, [], pending, 109, [106]).kind, "local");
  assert.doesNotMatch(describe(strategy(0, ["500"], pending, 106)), /UX_DESIGN=/);
  assert.match(describe(strategy(0, [], pending, 107, [106])), /UX_REVIEW=/);
});

test("only complete new design records enter review, preserving legacy proposals", async () => {
  const { summarize } = await import("../scripts/ux-history.mjs");
  const plan = strategy(0, [], [], 106);
  const candidate = { hash: "d".repeat(64), typed: true, peerReplied: true };
  const run = changes => summarize([{ cycle: 106, plan, candidate: { ...candidate, ...changes } }], "");
  assert.equal(run({}).held.length, 1);
  assert.equal(run({}).pending.length, 0);
  const partial = { replay: "steps" };
  assert.equal(run({ evidence: partial }).pending.length, 0);
  const { verifyCandidate } = await import("../scripts/ux-integration.mjs");
  await assert.rejects(verifyCandidate("", "", run({ evidence: partial }).held[0]), /缺少验证记录/);
  const evidence = { ...partial, baseline: "A", candidate: "B", alternative: "C",
    desktop: "keyboard", mobile: "touch", cost: "cost", counterexample: "exception" };
  assert.equal(run({ evidence, typed: false }).held.length, 1);
  assert.equal(run({ evidence, peerReplied: false }).held.length, 1);
  assert.deepEqual(run({ evidence }).designs, [106]);
  assert.equal(run({ evidence }).pending[0].task, plan.task);
  assert.equal(summarize([{ cycle: 90, candidate }], "").pending.length, 1);
});
