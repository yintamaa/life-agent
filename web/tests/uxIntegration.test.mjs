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
