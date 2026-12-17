import { test } from "node:test";
import assert from "node:assert/strict";
import { improved } from "../scripts/ux-repair.mjs";
import { approvedStyle, proposal } from "../scripts/ux-style.mjs";

const result = 'UX_STYLE={".example button":{"min-height":40,"border-radius":10},".example a":{"min-height":36}}';
test("only allow agreed numeric style decisions from a completed team", () => {
  const lead = { agent: "ux-codex", runtime: "codex", status: "idle", team: { phase: "done" }, result };
  const peer = { agent: "ux-agy", runtime: "agy", status: "idle", result };
  assert.ok(approvedStyle(lead, [peer])?.includes("40px"));
  assert.equal(approvedStyle(lead, []), undefined);
  for (const override of [{ runtime: "codex" }, { status: "failed" }, { result: result.replace("40", "42") }])
    assert.equal(approvedStyle(lead, [{ ...peer, ...override }]), undefined);
  for (const invalid of [result + "\n" + result, result.replace("40", "999"), result.replace(".example", "body{}"),
    result.replace("40", '"url(x)"'), result.replace("min-height", "opacity")])
    assert.equal(proposal(invalid), undefined);
});
test("must improve two states without losing coverage or introducing warnings", () => {
  const row = { name: "today", controls: 2, compact: [{}], small: [], overflow: 0, unnamed: 0, alerts: [] };
  const fixed = { ...row, compact: [] };
  assert.equal(improved([row, row], [fixed, fixed]), true);
  assert.equal(improved([row], [fixed]), false);
  for (const candidate of [row, { ...fixed, controls: 1 }, { ...fixed, overflow: 4 },
    { ...fixed, small: ["另一个"] }, { ...fixed, alerts: ["错误"] }])
    assert.equal(improved([row, row], [candidate, fixed]), false);
});
