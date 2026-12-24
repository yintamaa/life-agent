import test from "node:test";
import assert from "node:assert/strict";
import { browserAction, composerKeyDown, liveKeys, queueKey, sendOnEnter, shortcutLabel } from "../src/packages/composer/index.ts";

test("browser activity shows the title and hides truncated scripts", () => {
  assert.equal(browserAction('{"code":"readSource()","title":"读取工作区配置"}'), "读取工作区配置");
  assert.equal(browserAction('{"code":"readSou'), "操作浏览器或应用");
  assert.equal(browserAction("读取工作区配置"), "读取工作区配置");
  assert.equal(browserAction('{"code":', "Control a browser or app"), "Control a browser or app");
  assert.equal(browserAction('{"title":"操作浏览器或应用"}', "Control a browser or app"), "操作浏览器或应用");
});

function press(props, running = true) {
  const actions = [];
  composerKeyDown({ key: "Enter", nativeEvent: {}, preventDefault: () => actions.push("prevent"), ...props }, {
    submit: () => actions.push(running ? "steer" : "send"),
    queue: running ? () => actions.push("queue") : undefined,
    stop: running ? () => actions.push("stop") : undefined,
  });
  return actions;
}

test("Enter steers, Cmd/Ctrl+Enter queues, Shift+Enter always edits the draft", () => {
  assert.deepEqual(press({}), ["prevent", "steer"]);
  assert.deepEqual(press({}, false), ["prevent", "send"]);
  for (const modifier of [{ ctrlKey: true }, { metaKey: true }]) {
    assert.deepEqual(press(modifier), ["prevent", "queue"]);
    assert.deepEqual(press(modifier, false), ["prevent", "send"]);
    assert.deepEqual(press({ ...modifier, shiftKey: true }), []);
    assert.deepEqual(press({ ...modifier, repeat: true }), ["prevent"]);
  }
  for (const running of [true, false]) {
    assert.deepEqual(press({ shiftKey: true }, running), []);
    assert.deepEqual(press({ altKey: true }, running), []);
  }
  assert.equal(liveKeys, `Enter 插话 · ${queueKey} 排队 · Shift+Enter 换行`);
});

test("only plain Escape stops an active turn, without taking over other shortcuts or IME", () => {
  assert.deepEqual(press({ key: "Escape" }), ["prevent", "stop"]);
  assert.deepEqual(press({ key: "Escape" }, false), []);
  assert.deepEqual(press({ key: "Escape", repeat: true }), ["prevent"]);
  for (const modifier of ["ctrlKey", "metaKey", "shiftKey", "altKey"]) {
    assert.deepEqual(press({ key: "Escape", [modifier]: true }), []);
  }
  for (const key of [{ key: "Escape" }, { ctrlKey: true }, { metaKey: true }, {}]) {
    assert.deepEqual(press({ ...key, nativeEvent: { isComposing: true } }), []);
    assert.deepEqual(press({ ...key, nativeEvent: { keyCode: 229 } }), []);
    assert.deepEqual(press({ ...key, defaultPrevented: true }), []);
  }
});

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

test("the browser platform controls search and queue key labels", () => {
  for (const platform of ["Win32", "Win64", "Linux x86_64"]) {
    assert.equal(shortcutLabel("K", platform), "Ctrl+K");
    assert.equal(shortcutLabel("Enter", platform), "Ctrl+Enter");
  }
  for (const platform of ["MacIntel", "iPad"]) {
    assert.equal(shortcutLabel("K", platform), "⌘K");
    assert.equal(shortcutLabel("Enter", platform), "⌘+Enter");
  }
});
