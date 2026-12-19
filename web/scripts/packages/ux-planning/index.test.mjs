import { test } from "node:test";
import assert from "node:assert/strict";
import { schedule, evidence } from "./index.mjs";

test("failure, fresh review, rotation and backlog share a configurable interval", () => {
  const policy = { interval: 3, journeys: [{ kind: "structure" }, { kind: "local" }] };
  const run = (cycle, failures = []) => schedule(policy, { cycle, failures, designs: [4], pending: [{ cycle: 4 }, { cycle: 1 }] });
  assert.equal(run(5, ["error"]).mode, "regression");
  assert.equal(run(5).item.cycle, 4);
  assert.equal(run(6).item.cycle, 1);
  assert.equal(run(7).kind, "local");
  policy.interval = 4;
  assert.equal(run(7).item.cycle, 1);
});

test("structural claims require a distinct alternative and replay", () => {
  const local = { baseline: "A", candidate: "B", desktop: "keyboard", mobile: "touch", cost: "cost", counterexample: "exception" };
  const line = data => "UX_DESIGN=" + JSON.stringify(data);
  const full = { ...local, alternative: "C", replay: "open, return" };
  assert.deepEqual(evidence(line(local), "local"), local);
  assert.deepEqual(evidence(line(full), "structure"), full);
  for (const value of [line(local), line({ ...full, mobile: " " }), line({ ...full, alternative: " B " }),
    line({ ...full, replay: "" }), line(full) + "\n" + line(full), "UX_DESIGN={", "", undefined])
    assert.equal(evidence(value, "structure"), null);
});
