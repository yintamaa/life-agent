import { test } from "node:test";
import assert from "node:assert/strict";
import { createOutbox } from "../src/packages/composer/outbox.ts";

test("one in-flight ticket and late success cannot erase a newer identical draft", () => {
  const box = createOutbox();
  box.edit({ text: "A" });
  const ticket = box.begin("send", () => "one");
  assert.equal(box.begin("send", () => "two"), undefined);
  box.edit({ text: "B" });
  box.edit({ text: "A", skill: "review", images: [{ url: "sample", size: 5 }] });
  box.finish(ticket, "ok");
  assert.equal(box.snapshot().text, "A");
  assert.equal(box.snapshot().images.length, 1);
  assert.equal(box.snapshot().skill, "review");
  box.finish(box.begin("send", () => "two"), "ok");
  assert.equal(box.snapshot().text, "");
  assert.equal(box.snapshot().images.length, 0);
});

test("only an unchanged draft retries the unknown request, conflicts require manual resolution", () => {
  const box = createOutbox();
  box.edit({ text: "A" });
  const ticket = box.begin("owner", () => "one");
  box.finish(ticket, "unknown");
  assert.equal(box.begin("send", () => "two"), undefined);
  const retry = box.begin("owner", () => "two");
  assert.equal(retry.key, "one");
  box.finish(retry, "conflict");
  assert.equal(box.begin("owner", () => "two"), undefined);
  box.acknowledge();
  assert.equal(box.begin("owner", () => "two").key, "two");
});

test("unknown receipt never crosses a turn or lease change", () => {
  for (const action of ["send", "owner", "queue"]) {
    const box = createOutbox();
    box.edit({ text: "等待确认" });
    const ticket = box.begin(action, () => "original", "session:turn-1");
    box.finish(ticket, "unknown");
    assert.equal(box.begin(action, () => "new", "session:turn-2"), undefined);
    assert.equal(box.snapshot().text, "等待确认");
    assert.equal(box.begin(action, () => "new", "session:turn-1").key, "original");
  }
});
