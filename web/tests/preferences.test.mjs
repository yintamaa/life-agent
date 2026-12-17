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

test("settings browser renders the requested category and falls back for stale links", async () => {
  const { createElement } = await import("react");
  const { renderToStaticMarkup } = await import("react-dom/server");
  const server = await createServer({ configFile: false, esbuild: { jsx: "automatic" },
    server: { middlewareMode: true, hmr: false, watch: null }, optimizeDeps: { noDiscovery: true } });
  try {
    const { SettingsBrowser } = await server.ssrLoadModule("/src/packages/preferences/index.tsx");
    const categories = [
      { id: "general", title: "通用", hint: "首页", content: "默认打开页" },
      { id: "messages", title: "消息", hint: "插件", content: "接入渠道" },
    ];
    const render = selected => renderToStaticMarkup(createElement(SettingsBrowser, { selected, categories, open() {} }));
    assert.match(render("messages"), /<h2>消息<\/h2>接入渠道/);
    assert.match(render("obsolete"), /<h2>通用<\/h2>默认打开页/);
    assert.match(render(null), /data-detail="false"/);
  } finally { await server.close(); }
});
