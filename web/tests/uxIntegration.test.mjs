import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { resolve } from "node:path";
import { evaluateJourney } from "../scripts/packages/ux-evaluation/index.mjs";
import { decision, patchFiles, patchLocation, applySnapshot } from "../scripts/ux-integration.mjs";
import { summarize } from "../scripts/ux-history.mjs";
import { model } from "../scripts/ux-team.mjs";

const hash = "a".repeat(64);
const result = "UX_REVIEW=accept " + hash;
const task = { id: "lead", agent: "ux-gemini", runtime: "agy", model, team: { phase: "done" }, status: "idle", result };
const child = { parent_id: task.id, agent: "ux-codex", runtime: "codex", team: { round: 1 }, status: "idle", result };
test("both people must review the same complete patch in one team", () => {
  assert.equal(decision(task, [child], hash), "accept");
  for (const other of [{ result: result.slice(0,-1) }, { result: result + "\n" + result },
    { parent_id: "other" }, { status: "failed" }, { result: result.replace("accept", "decline") }])
    assert.equal(decision(task, [{ ...child, ...other }], hash), "hold");
  assert.equal(decision(task, [child, child], hash), "hold");
  assert.equal(decision({ ...task, model: "default" }, [child], hash), "hold");
});

test("retire reviewed items without conflating acceptance and delivery", () => {
  const offer = { cycle: 4, candidate: { hash, typed: true } };
  const review = { cycle: 5, review: { hash, vote: "accept" } };
  const ledger = summarize([review, offer], "");
  assert.equal(ledger.held.length, 1);
  assert.equal(ledger.pending.length + ledger.integrated.length, 0);
  assert.equal(summarize([review, offer], "f".repeat(40) + "\nUX-Candidate: " + hash).integrated.length, 1);
  assert.equal(summarize([offer, { ...review, review: { hash, vote: "decline" } }], "").declined.length, 1);
});

test("match user journeys with different action and control counts but reject lost coverage", () => {
  const row = { name: "order", controls: 6, overflow: 0, unnamed: 0, alerts: [], small: [] };
  const flow = { name: "order", passed: true, actions: 3 };
  const old = { inventory: [row], flows: [flow] };
  for (const actions of [2, 4]) {
    const next = { inventory: [{ ...row, controls: 4 }], flows: [{ ...flow, actions }] };
    assert.equal(evaluateJourney(old, next).changes.length, 2);
  }
  for (const changes of [{ name: "other" }, { small: ["x"] }, { overflow: 2 }, { unnamed: 1 }])
    assert.ok(evaluateJourney(old, { ...old, inventory: [{ ...row, ...changes }] }).issue);
  assert.ok(evaluateJourney(old, { ...old, flows: [{ ...flow, passed: false }] }).issue);
});

test("authenticate source diff and really apply under nested scratch path", async () => {
  const dir = await mkdtemp(resolve(".ux-test-"));
  const path = "web/src/test.ts";
  const patch = `diff --git a/${path} b/${path}
new file mode 100644
--- /dev/null
+++ b/${path}
@@ -0,0 +1 @@
+export const value = 42;
`;
  const digest = text => createHash("sha256").update(text).digest("hex");
  try {
    assert.deepEqual(patchFiles(patch, digest(patch)), [path]);
    assert.throws(() => patchFiles(patch, hash));
    for (const invalid of [patch.replaceAll(path, "web/scripts/test.ts"), patch.replace("100644", "120000")])
      assert.throws(() => patchFiles(invalid, digest(invalid)));
    assert.throws(() => patchLocation(dir, { base: "..", cycle: 2 }));
    applySnapshot(dir, patch);
    assert.match(await readFile(resolve(dir, path), "utf8"), /42/);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test("check application against the commit without touching the working index", async () => {
  const { execFileSync } = await import("node:child_process");
  const { writeFile, mkdir } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { appliesTo } = await import("../scripts/ux-integration.mjs");
  const before = process.cwd();
  const dir = await mkdtemp(resolve(tmpdir(), "ux-preflight-"));
  try {
    process.chdir(dir);
    const git = (...args) => execFileSync("git", args, {encoding: "utf8"}).trim();
    git("init", "-q");
    await mkdir("web/src", {recursive: true});
    const path = "web/src/view.ts";
    await writeFile(path, "original\n");
    git("add", path);
    git("-c", "user.name=Test", "-c", "user.email=test@example.org", "commit", "-qm", "initial");
    const initial = git("rev-parse", "HEAD");
    await writeFile(path, "candidate\n");
    const patch = execFileSync("git", ["diff", "--", path]);
    const digest = createHash("sha256").update(patch).digest("hex");
    await writeFile(path, "mobile\n");
    git("add", path);
    const staged = git("write-tree");
    assert.equal(await appliesTo(initial, patch, digest, dir), true);
    assert.equal(await appliesTo(staged, patch, digest, dir), false);
    await assert.rejects(appliesTo(initial, patch, hash, dir), /摘要/);
    assert.equal(git("write-tree"), staged);
    assert.equal(await readFile(path, "utf8"), "mobile\n");
  } finally { process.chdir(before); await rm(dir, {recursive: true, force: true}); }
});

test("adaptation retires the original and reviews the replacement independently", async () => {
  const { brief } = await import("../scripts/ux-brief.mjs");
  const { strategy } = await import("../scripts/ux-cycle.mjs");
  const original = { cycle: 106, candidate: { hash, typed: true } };
  const next = "b".repeat(64);
  const row = { cycle: 107, plan: { mode: "adapt", source: { hash, cycle: 106 }, kind: "local" },
    candidate: { hash: next, typed: true, peerReplied: true, evidence: { baseline: "A", candidate: "B",
      desktop: "keys", mobile: "touch", cost: "cost", counterexample: "exception" } } };
  const ledger = summarize([row, original], "");
  assert.equal(ledger.held[0].adaptedAt, 107);
  assert.equal(ledger.pending.length, 1);
  assert.equal(strategy(0, [], ledger.pending, 108).item.hash, next);
  assert.equal(ledger.integrated.length, 0);
  const prompt = brief("head", "out", "prior", { ...row.plan, patch: "candidate.patch" });
  assert.match(prompt, /旧票无效/);
  assert.match(prompt, /UX_DESIGN=/);
  assert.doesNotMatch(prompt, /UX_REVIEW=/);
  assert.equal(summarize([original, { ...row, outcome: "任务中断", candidate: undefined }], "").pending.length, 1);
});
