import { test } from "node:test";
import assert from "node:assert/strict";
import { consensus, improved } from "../scripts/ux-repair.mjs";

test("automatic repair requires two completed matching votes", () => {
  const lead = { agent: "ux-codex", runtime: "codex", status: "idle", team: { phase: "done" }, result: "UX_FIX=ask" };
  const peer = { agent: "ux-agy", runtime: "agy", status: "idle", result: "独立复核\nUX_FIX=ask" };
  assert.equal(consensus(lead, [peer]), "ask");
  assert.equal(consensus(lead, []), null);
  for (const override of [{ runtime: "codex" }, { status: "failed" }, { result: "UX_FIX=search" },
    { result: "UX_FIX=ask\nUX_FIX=none" }, { result: "UX_FIX=ask && echo" }])
    assert.equal(consensus(lead, [{ ...peer, ...override }]), null);
  assert.equal(consensus({ ...lead, team: { phase: "planning" } }, [peer]), null);
});

test("a repair must eliminate its own finding without losing coverage or adding warnings", () => {
  const row = { name: "today", controls: 2, small: ["· 示例"], overflow: 0, unnamed: 0, alerts: [] };
  const fixed = { ...row, small: [] };
  assert.equal(improved([row], [fixed], "ask"), true);
  assert.equal(improved([row], [fixed], "wall"), false);
  for (const candidate of [[], [row], [{ ...fixed, controls: 1 }], [{ ...fixed, overflow: 4 }],
    [{ ...fixed, small: ["另一个"] }], [{ ...fixed, alerts: ["错误"] }]])
    assert.equal(improved([row], candidate, "ask"), false);
});
