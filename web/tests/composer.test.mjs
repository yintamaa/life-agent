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
