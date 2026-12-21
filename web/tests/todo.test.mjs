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
    const captured = { id: "message:req", title: "核对预算", revision: 2, done: false, tasks: [],
      capture: { id: "req", revision: 2, reason: "请你处理", state: "waiting", text: "请核对预算" } };
    const ignored = { ...captured, done: true, id: "message:other", title: "误判",
      capture: { ...captured.capture, id: "other", state: "ignored" } };
    const checklist = target => renderToStaticMarkup(createElement(Checklist, {
      items: [captured, ignored], target, today: "2026-12-21", newID: () => "new", setState() {},
    }));
    assert.match(checklist(captured.id), /聊天自动加入 · 请你处理 · 等回复/);
    assert.doesNotMatch(checklist(captured.id), /误判/);
    assert.match(checklist(ignored.id), /误判/);
    assert.match(checklist(ignored.id), />恢复</);
    assert.doesNotMatch(checklist(ignored.id), /交给 Agent|checkbox/);
    assert.match(checklist("missing"), /没有找到这条待办/);
    const advice = renderToStaticMarkup(createElement(Checklist, {
      items: [
        { ...captured, advice: "prepare", capture: { ...captured.capture, state: "open", manual: true, acceptance: "我来吧" } },
        { ...captured, id: "message:next", advice: "decide", capture: { ...captured.capture, state: "open" } },
      ], today: "2026-12-21", newID: () => "new",
    }));
    assert.match(advice, /聊天手动加入/);
    assert.match(advice, /我的回复 · 我来吧/);
    assert.match(advice, /让 Agent 起草/);
    assert.match(advice, /让 Agent 列选项/);
  } finally { await server.close(); }
});
