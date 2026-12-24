import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import ts from "typescript";
import { createServer } from "vite";
import {
  initLanguage, languageKey, locale, selectLanguage, snapshot, subscribe, tr,
} from "../src/packages/language/locale.ts";

test("language is local, defaults to Chinese and survives storage failures without changing user text", t => {
  const storage = new Map([[languageKey, "invalid"]]);
  let blocked = false;
  const localStorage = {
    getItem: key => storage.get(key) ?? null,
    setItem(key, value) {
      if (blocked) throw new Error("unavailable");
      storage.set(key, value);
    },
  };
  const window = new EventTarget();
  for (const [key, value] of Object.entries({ window, localStorage })) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { value, configurable: true });
    t.after(() => previous ? Object.defineProperty(globalThis, key, previous) : delete globalThis[key]);
  }
  const catalog = { "今天": "Today", "从{0}到{1}": "{1} from {0}" };
  initLanguage(catalog);
  assert.equal(locale(), "zh-CN");
  assert.equal(tr("今天"), "今天");
  let changes = 0;
  const off = subscribe(() => changes++);
  blocked = true;
  selectLanguage("en");
  assert.deepEqual(snapshot(), { language: "en", temporary: true });
  assert.equal(storage.get(languageKey), "invalid");
  assert.equal(tr("今天"), "Today");
  assert.equal(tr("从{0}到{1}", "今天", "{0} $&"), "{0} $& from 今天");
  assert.equal(tr("原文"), "原文");
  assert.equal(tr("constructor"), "constructor");
  blocked = false;
  selectLanguage("en");
  assert.equal(storage.get(languageKey), "en");
  assert.deepEqual(snapshot(), { language: "en", temporary: false });
  initLanguage(catalog);
  assert.equal(locale(), "en");
  storage.clear();
  const broadcast = key => window.dispatchEvent(Object.assign(new Event("storage"), { key }));
  broadcast("different key");
  assert.equal(locale(), "en");
  broadcast(null);
  assert.equal(locale(), "zh-CN");
  storage.set(languageKey, "en");
  broadcast(languageKey);
  assert.equal(locale(), "en");
  assert.equal(changes, 4);
  off();
  selectLanguage("zh-CN");
  assert.equal(changes, 4);
});

test("English covers explicit UI labels and keeps every interpolation slot", async t => {
  const vite = await createServer({ configFile: false, server: { middlewareMode: true, hmr: false, watch: null },
    optimizeDeps: { noDiscovery: true } });
  t.after(() => vite.close());
  const { english } = await vite.ssrLoadModule("/src/i18n/en.ts");
  assert.equal(english["插件版本 {0}"], "Plugin version {0}");
  const slots = text => (text.match(/\{\d+\}/g) ?? []).sort();
  for (const [key, value] of Object.entries(english)) {
    assert.ok(value.trim(), key);
    assert.deepEqual(slots(value), slots(key), key);
  }
  const root = fileURLToPath(new URL("../src/", import.meta.url));
  const missing = new Set();
  function check(node) {
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === "tr") {
      const [label] = node.arguments;
      if (label && ts.isStringLiteralLike(label) && !Object.hasOwn(english, label.text)) missing.add(label.text);
    }
    ts.forEachChild(node, check);
  }
  for (const path of readdirSync(root, { recursive: true })) {
    if (!/\.tsx?$/.test(path) || path.startsWith("i18n/")) continue;
    check(ts.createSourceFile(path, readFileSync(join(root, path), "utf8"), ts.ScriptTarget.Latest));
  }
  assert.deepEqual([...missing], []);
});
