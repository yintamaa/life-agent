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
    const sessions = { entries: [], allEntries: [], projectEntries: [], projects: { choices: [], tabs: [] },
      origin: "manual", display: { value: { groupSize: 8 } } };
    const html = renderToStaticMarkup(createElement(SessionRail, { sessions, onNewSession() {} }));
    assert.match(html, /<button[^>]+aria-label="新建会话"/);
    assert.match(html, /aria-label="会话显示"/);
    assert.doesNotMatch(html, /会话排列方式|按项目筛选/);
    const { PreferenceFields } = await server.ssrLoadModule("/src/packages/preferences/index.tsx");
    assert.doesNotMatch(renderToStaticMarkup(createElement(PreferenceFields, { pages: [], value: {} })), /每组显示|紧凑模式/);
    const updatedAt = new Date().toISOString();
    const rows = Array.from({ length: 15 }, (_, index) => ({
      id: String(index), title: `主会话${index}`, state: "done", updatedAt,
    }));
    const child = { ...rows[0], id: "child", title: "派生任务", state: "needs", parentId: "0", automatic: true };
    for (const size of [4, 8, 12, 20]) {
      const current = { ...sessions, entries: rows, allEntries: [child, ...rows], projectEntries: [child, ...rows],
        display: { value: { groupSize: size, compactSessions: true } } };
      const rail = renderToStaticMarkup(createElement(SessionRail, { sessions: current, onNewSession() {} }));
      assert.equal(rail.match(/session-row compact dense/g)?.length, Math.min(size, 15));
      assert.match(rail, /1 个子代理/);
      assert.match(rail, /1 等你/);
      assert.doesNotMatch(rail, /派生任务/);
    }
  } finally { await server.close(); }
});

test("project shortcuts stay put on refresh, and a menu choice survives returning to all", async () => {
  const server = await createServer({ configFile: false, esbuild: { jsx: "automatic" },
    server: { middlewareMode: true, hmr: false, watch: null, ws: false }, optimizeDeps: { noDiscovery: true } });
  try {
    const { ProjectTabs, projectShortcuts } = await server.ssrLoadModule("/src/packages/project-tabs/index.tsx");
    const choices = ["小刺", "官网", "手册"].map(name => ({ key: name, name }));
    const keys = tabs => tabs.map(tab => tab.key);
    const archive = { key: "history", name: "旧版", menuOnly: true };
    assert.deepEqual(keys(projectShortcuts([archive], [])), []);
    assert.deepEqual(keys(projectShortcuts([archive, ...choices], [])), ["小刺", "官网"]);
    assert.deepEqual(keys(projectShortcuts([archive, ...choices], [], archive)), ["小刺", "history"]);
    const initial = projectShortcuts(choices, []);
    assert.deepEqual(keys(initial), ["小刺", "官网"]);
    const reranked = [choices[2], choices[1], choices[0]];
    assert.deepEqual(keys(projectShortcuts(reranked, keys(initial))), keys(initial));
    const tabs = projectShortcuts(reranked, keys(initial), choices[2]);
    assert.deepEqual(keys(tabs), ["小刺", "手册"]);
    assert.deepEqual(keys(projectShortcuts(choices, keys(tabs))), keys(tabs));
    const missing = projectShortcuts([], keys(tabs), choices[2]);
    const markup = renderToStaticMarkup(createElement(ProjectTabs, { choices: [], tabs: missing, value: choices[2] }));
    assert.match(markup, /全部项目/);
    assert.match(markup, /aria-pressed="true"[^>]*><bdi>手册/);
    const named = { key: "manual", name: "手册 · 家", detail: "手册 · 家 · /work/手册" };
    const picker = renderToStaticMarkup(createElement(ProjectTabs, { choices: [named, archive], tabs: [named] }));
    assert.match(picker, /<option value="manual">手册 · 家 · \/work\/手册<\/option>/);
    const { SessionRail } = await server.ssrLoadModule("/src/components/SessionList.tsx");
    const entry = { id: "guide", title: "文档勘误", state: "idle", updatedAt: new Date().toISOString() };
    const past = { ...entry, id: "past", title: "其他目录的记录", state: "stopped", hidden: false, node: "dev" };
    const sessions = { entries: [entry], allEntries: [entry, past], projectEntries: [entry], projects: { choices, tabs, value: choices[2] },
      origin: "manual", display: { value: { groupSize: 8 } } };
    const rail = renderToStaticMarkup(createElement(SessionRail, { sessions, onNewSession() {} }));
    assert.match(rail, /会话来源.*按项目筛选.*今天.*文档勘误/);
    assert.doesNotMatch(rail, /会话排列方式/);
    assert.match(rail, /aria-expanded="false"[^>]*>.*历史会话/);
    assert.doesNotMatch(rail, /其他目录的记录/);
    assert.doesNotMatch(picker, /旧版/);
    assert.match(picker, /显示更早项目（1）/);
    const older = renderToStaticMarkup(createElement(ProjectTabs, {
      choices: [archive, { key: "dormant", name: "旧手册", menuOnly: true }], tabs: [],
    }));
    assert.match(older, /显示更早项目（2）/);
    assert.doesNotMatch(older, /旧手册|旧版/);
    assert.deepEqual(keys(projectShortcuts([archive, ...choices], ["history", "小刺"])), ["小刺", "官网"]);
    const { SessionPicker } = await server.ssrLoadModule("/src/components/SessionList.tsx");
    const history = renderToStaticMarkup(createElement(SessionPicker, { sessions, initial: "历史", browseByTouch: true }));
    assert.match(history, /其他目录的记录/);
    assert.doesNotMatch(history, /按项目筛选|文档勘误/);
  } finally { await server.close(); }
});
