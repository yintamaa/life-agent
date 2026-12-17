import test from "node:test";
import assert from "node:assert/strict";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createServer } from "vite";

test("a finished agent task leaves the overdue personal item open", async () => {
  const server = await createServer({
    configFile: false, esbuild: { jsx: "automatic" },
    server: { middlewareMode: true, hmr: false, watch: null },
    optimizeDeps: { noDiscovery: true },
  });
  try {
    const { Checklist } = await server.ssrLoadModule("/src/packages/todo/index.tsx");
    const items = [{ id: "1", title: "述职", done: false, due: "2026-12-17", source: "周会",
      conversation: "a", tasks: [{ id: "t", title: "整理素材", status: "已关闭" }] },
      { id: "2", title: "已办事项", done: true, tasks: [] }];
    const html = renderToStaticMarkup(createElement(Checklist, { items, today: "2026-12-18", newID: () => "3" }));
    assert.match(html, /已逾期/);
    assert.match(html, /aria-checked="false"/);
    assert.match(html, /整理素材/);
    assert.match(html, /周会/);
    assert.doesNotMatch(html, /已办事项/);
  } finally { await server.close(); }
});
