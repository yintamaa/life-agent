import test from "node:test";
import assert from "node:assert/strict";
import { sendOnEnter } from "../src/packages/composer/index.ts";

test("Enter sends once, preserves multiline, IME and previously handled keys", () => {
  function key(props) {
    const result = [];
    sendOnEnter({ key: "Enter", nativeEvent: {}, preventDefault: () => result.push("prevent"), ...props }, () => result.push("send"));
    return result;
  }
  for (const props of [{}, { ctrlKey: true }, { metaKey: true }]) assert.deepEqual(key(props), ["prevent", "send"]);
  for (const props of [{ key: "Escape" }, { shiftKey: true }, { altKey: true }, { defaultPrevented: true },
    { nativeEvent: { isComposing: true } }, { nativeEvent: { keyCode: 229 } }]) assert.deepEqual(key(props), []);
  assert.deepEqual(key({ repeat: true }), ["prevent"]);
});

import { deliveryState, retryDelay } from "../src/packages/composer/index.ts";
test("only an unexpired unchanged draft and target may leave the waiting state", () => {
  const intent = { target: "a", text: "正文", until: 100 };
  assert.equal(deliveryState(intent, "a", "正文", false, 90), "wait");
  assert.equal(deliveryState(intent, "a", "正文", true, 90), "send");
  assert.equal(deliveryState(intent, "b", "正文", true, 90), "cancel");
  assert.equal(deliveryState(intent, "a", "新内容", true, 90), "cancel");
  assert.equal(deliveryState(intent, "a", "正文", true, 100), "cancel");
  assert.deepEqual([0, 1, 2, 3, 4].map(retryDelay), [500, 1500, 4000, null, null]);
});
