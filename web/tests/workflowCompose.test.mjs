import test from "node:test";
import assert from "node:assert/strict";
import { copyStep, inputFields, outputFields } from "../src/packages/workflow-packs/compose.ts";

test("copies retain references after reorder and only ask for used inputs", () => {
  const read = { id: "read", args: { id: { ref: "input.issue" } }, contract: { outputs: { title: "string" } } };
  const draft = { id: "draft", args: { instruction: "fixed", subject: { ref: "read.title" } },
    confirm: true, contract: { outputs: { text: "string" } } };
  const steps = [copyStep(read), copyStep(read, "second"), copyStep(draft)];
  assert.deepEqual(steps[2].refs, { subject: "read.title" });
  assert.equal(steps[2].confirm, true);
  assert.deepEqual(inputFields(["issue", "question"], { steps }), ["issue"]);
  const plan = { steps: [read, draft] };
  const reordered = [steps[1], steps[0], steps[2]];
  assert.deepEqual(outputFields(plan, reordered).map(item => item.ref), ["second.title", "read.title", "draft.text"]);
  assert.equal(steps[2].refs.subject, "read.title");
  assert.deepEqual(outputFields(plan, [steps[1]]).map(item => item.ref), ["second.title"]);
});
