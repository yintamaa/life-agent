import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "vite";

test("workspace preferences accept only listed pages, page sizes and refresh intervals", async () => {
  const server = await createServer({ configFile: false, esbuild: { jsx: "automatic" },
    server: { middlewareMode: true, hmr: false, watch: null }, optimizeDeps: { noDiscovery: true } });
  const original = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  try {
    const { readPreferences } = await server.ssrLoadModule("/src/packages/preferences/index.tsx");
    const pages = [{ key: "today" }, { key: "todo" }];
    const defaults = { start: "today", groupSize: 8, refreshSeconds: 30 };
    let raw;
    Object.defineProperty(globalThis, "localStorage", { configurable: true, value: {
      getItem() { if (raw === undefined) throw Error("blocked"); return raw; },
    } });
    for (raw of [undefined, null, "null", "{", '{"start":"session","groupSize":0,"refreshSeconds":-5}']) {
      assert.deepEqual(readPreferences(pages), defaults);
    }
    raw = '{"start":"todo","groupSize":4,"refreshSeconds":60}';
    assert.deepEqual(readPreferences(pages), JSON.parse(raw));
    raw = '{"start":"retired","groupSize":12,"refreshSeconds":"30"}';
    assert.deepEqual(readPreferences(pages), { ...defaults, groupSize: 12 });
  } finally {
    if (original) Object.defineProperty(globalThis, "localStorage", original);
    else delete globalThis.localStorage;
    await server.close();
  }
});

test("config changes include only modified fields and the loaded version", async () => {
  const server = await createServer({ configFile: false, esbuild: { jsx: "automatic" },
    server: { middlewareMode: true, hmr: false, watch: null }, optimizeDeps: { noDiscovery: true } });
  try {
    const { changes } = await server.ssrLoadModule("/src/packages/preferences/index.tsx");
    const snapshot = { version: "a", fields: [{ key: "vip", value: "A" }, { key: "limit", value: "4" }] };
    assert.deepEqual(changes(snapshot, { vip: "", limit: "4", extra: "B" }), { version: "a", values: { vip: "" } });
  } finally { await server.close(); }
});
