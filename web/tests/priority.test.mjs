import test from "node:test";
import assert from "node:assert/strict";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createServer } from "vite";

test("priority brief shows three actionable items, hidden urgent count and independent states", async () => {
  const server = await createServer({
    configFile: false, esbuild: { jsx: "automatic" },
    server: { middlewareMode: true, hmr: false, watch: null },
    optimizeDeps: { noDiscovery: true },
  });
  try {
    const { PriorityBrief } = await server.ssrLoadModule("/src/packages/priority/index.tsx");
    const items = ["open", "open", "open", "open", "done", "later", "waiting"].map((state, id) => ({
      id, state, rank: 1, title: `请求-${id}`, text: `原文-${id}`, sent: 100, chat: "同一个群",
    }));
    const render = compact => renderToStaticMarkup(createElement(PriorityBrief, { compact, initial: { items, ai: false } }));
    assert.match(render(true), /4 件优先/);
    const panel = render(false);
    assert.match(panel, /原文-2/);
    assert.doesNotMatch(panel, /请求-[3456]/);
    assert.match(panel, /查看全部 4 件/);
    assert.match(panel, /等回复 1/);
    assert.match(panel, /稍后 1/);
    assert.match(panel, /已处理 1/);
    const home = entries => renderToStaticMarkup(createElement(PriorityBrief, {
      home: true, initial: { items: entries, ai: false }, sync: "上次同步 10:20", onDelegate: () => {},
    }));
    assert.match(home([]), /今日重点/);
    assert.match(home([]), /AI 未开启/);
    assert.match(home([]), /上次同步 10:20/);
    assert.match(home([]), /暂未发现/);
    assert.match(home(items), /交给小刺/);
    assert.match(home(items.slice(4)), /等回复 1/);
    assert.match(home(items), /请求-2/);
    assert.doesNotMatch(home(items), /需要看的会话|请求-3/);
  } finally { await server.close(); }
});
