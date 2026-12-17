import test from "node:test";
import assert from "node:assert/strict";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createServer } from "vite";

test("the first session can be created before any sessions exist", async () => {
  const server = await createServer({ configFile: false, esbuild: { jsx: "automatic" },
    server: { middlewareMode: true, hmr: false, watch: null }, optimizeDeps: { noDiscovery: true } });
  try {
    const { SessionRail } = await server.ssrLoadModule("/src/components/SessionList.tsx");
    const sessions = { entries: [], allEntries: [], view: "recent", origin: "manual" };
    const html = renderToStaticMarkup(createElement(SessionRail, { sessions, pageSize: 8, onNewSession() {} }));
    assert.match(html, /<button[^>]+aria-label="新建会话"/);
  } finally { await server.close(); }
});
