import test from "node:test";
import assert from "node:assert/strict";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createServer } from "vite";

test("dialogue search shows escaped excerpts, scope, paging, offline and retry without stale results", async () => {
  const server = await createServer({ configFile: false, esbuild: { jsx: "automatic" },
    server: { middlewareMode: true, hmr: false, watch: null, ws: false }, optimizeDeps: { noDiscovery: true } });
  try {
    const { DialogueSearch } = await server.ssrLoadModule("/src/packages/session-search/index.tsx");
    const cursor = { id: "session", seq: 12, at: 100 };
    const data = { hits: [{ ...cursor, type: "user", title: "主会话", prefix: "<img>", text: "A&B", suffix: " 配对" }], next: cursor };
    let request;
    function render(props, result) {
      return renderToStaticMarkup(createElement(DialogueSearch, {
        term: " A&B ", touch: true, nodes: ["desk"], title: hit => hit.title,
        useResults(value) {
          request = value;
          return { input: { current: null }, busy: false, data, ...result };
        },
        ...props,
      }));
    }
    const html = render();
    assert.deepEqual(request, { query: "A&B", before: undefined, node: "" });
    assert.match(html, /工作台对话/);
    assert.match(html, /&lt;img&gt;<mark>A&amp;B<\/mark>/);
    assert.match(html, /下一页/);
    assert.doesNotMatch(render({ term: " " }), /<mark>/);
    assert.equal(request, null);
    const position = { trail: [cursor], top: 0, node: "desk", index: 0 };
    const next = render({ position }, { data: { hits: [], skipped: 2 } });
    assert.deepEqual(request, { query: "A&B", before: cursor, node: "desk" });
    assert.match(next, /有 2 个原窗口未能读取/);
    assert.match(next, /第 2 页/);
    const offline = render({ position, nodes: [] });
    assert.equal(request, null);
    assert.match(offline, /检查连接或切换搜索范围/);
    assert.doesNotMatch(offline, /没有匹配内容|<mark>/);
    const failed = render({ position }, { error: "error", feedback: "重试" });
    assert.match(failed, /重试/);
    assert.doesNotMatch(failed, /<mark>|没有匹配内容/);
  } finally { await server.close(); }
});
