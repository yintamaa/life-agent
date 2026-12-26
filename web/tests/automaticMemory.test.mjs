import test from "node:test";
import assert from "node:assert/strict";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createServer } from "vite";

async function load(t, name) {
  const server = await createServer({ configFile: false, esbuild: { jsx: "automatic" },
    server: { middlewareMode: true, hmr: false, watch: null }, optimizeDeps: { noDiscovery: true } });
  t.after(() => server.close());
  return server.ssrLoadModule("/src/packages/" + name);
}

test("memory has scope and undo, no speculative confirmation or stale title", async t => {
  const { MemoryReceipt, MemoryContext, LearningSwitch, audience, memoryError } = await load(t, "memory");
  assert.equal(audience({ project: "repo" }), "仅小刺 · #repo");
  assert.equal(audience({ shared: true, project: "repo" }), "项目 repo");
  const receipt = { action: "saved", id: "a", updated: 10, project: "repo", shared: true };
  const render = props => renderToStaticMarkup(createElement(MemoryReceipt, { receipt, href: "#/memory", ...props }));
  assert.match(render(), /已记住.*项目 repo.*撤销/);
  assert.doesNotMatch(render(), /确认/);
  assert.match(render({ receipt: { id: "b", updated: 17, action: "inferred" } }), /3 个话题.*仅小刺.*撤销/);
  assert.doesNotMatch(render({ changed: true }), /撤销/);
  assert.doesNotMatch(render({ receipt: { action: "paused" } }), /已记住/);
  assert.match(render({ receipt: { action: "failed" } }), /未能保存/);
  assert.match(render({ receipt: { action: "forgotten", id: "x", updated: 11 } }), /已移入归档.*撤销/);
  assert.match(memoryError(new Error("403")), /当前连接无权修改记忆/);
  assert.match(memoryError(new Error("已有新版")), /已有新版/);
  assert.equal(render({ receipt: undefined }), "");
  const references = renderToStaticMarkup(createElement(MemoryContext, { items: [
    { id: "old", updated: 1 }, { id: "active", title: "核对<版本>", project: "repo", updated: 2 }
  ] }));
  assert.match(references, /2 条记忆/);
  assert.match(references, /原版本已变更或移除/);
  assert.match(references, /核对&lt;版本&gt;/);
  const paused = renderToStaticMarkup(createElement(LearningSwitch, { enabled: false, busy: false }));
  assert.match(paused, /role="switch" aria-label="自动记忆" aria-checked="false"/);
  assert.match(paused, /跳过暂停期间/);
});

test("only built-in memory attribution changes with the interface language", async t => {
  const server = await createServer({ configFile: false, esbuild: { jsx: "automatic" },
    server: { middlewareMode: true, hmr: false, watch: null }, optimizeDeps: { noDiscovery: true } });
  t.after(() => server.close());
  const { memorySource, audience } = await server.ssrLoadModule("/src/packages/memory");
  const { initLanguage, selectLanguage } = await server.ssrLoadModule("/src/packages/language/locale.ts");
  const { english } = await server.ssrLoadModule("/src/i18n/en.ts");
  initLanguage(english);
  selectLanguage("en");
  assert.equal(memorySource("自动记忆 · a", "a"), "Automatic memory");
  assert.equal(memorySource("三个话题的相同偏好 · a", "a"), "Same preference in 3 topics");
  assert.equal(memorySource("独立复核通过 · a", "a"), "Passed independent review");
  assert.equal(memorySource("今天 · 原文", "a"), "今天 · 原文");
  assert.equal(memorySource("自动记忆 · 备忘", "a"), "自动记忆 · 备忘");
  assert.equal(audience({ shared: true, project: "今天" }), "Project 今天");
  selectLanguage("zh-CN");
  assert.equal(memorySource("自动记忆 · a", "a"), "自动记忆");
});

test("team action freezes the shown members and respects plan-only, IM and changed recipients", async t => {
  const { dispatchChoice } = await load(t, "team-dispatch");
  const team = { id: "example", members: ["dev", "test"] };
  const current = dispatchChoice("lead", team, false);
  assert.deepEqual(current.fields, { team_id: "example", team_target: { agent: "lead", members: ["dev", "test"] }, auto_start: true });
  const plan = { recipient: current.recipient, execute: false };
  assert.equal(dispatchChoice("lead", team, false, plan).execute, false);
  assert.equal(dispatchChoice("lead", team, true).execute, false);
  assert.equal(dispatchChoice("lead", undefined, true).execute, false);
  assert.equal(dispatchChoice("lead", undefined, false).execute, true);
  assert.equal(dispatchChoice("", undefined, false).execute, false);
  const consent = { recipient: current.recipient, execute: true };
  for (const change of [dispatchChoice("other", team, false, consent),
    dispatchChoice("lead", { ...team, members: ["new"] }, false, consent),
    dispatchChoice("lead", team, true, consent)]) assert.equal(change.execute, false);
});

test("a live correction retires the earlier undo button and stale context label", async t => {
  const { appendMemoryEvents } = await load(t, "memory");
  const initial = [
    { payload: { memory: { id: "old", action: "saved" } } },
    { payload: { included: [{ id: "old", title: "旧版" }, { id: "other", title: "其他" }] } },
  ];
  const events = appendMemoryEvents(initial, [{ payload: { memory: { id: "new", action: "replaced", replaced_id: "old" } } }]);
  assert.equal(events[0].payload.memory_changed, true);
  assert.equal(events[1].payload.included[0].title, undefined);
  assert.equal(events[1].payload.included[1].title, "其他");
  assert.equal(events[2].payload.memory_changed, undefined);
  assert.equal(initial[1].payload.included[0].title, "旧版");
  const forgotten = appendMemoryEvents(initial, [{payload:{memory:{id:"old", action:"forgotten", replaced_id:"old"}}}]);
  assert.equal(forgotten[0].payload.memory_changed, true);
  assert.equal(forgotten[2].payload.memory_changed, undefined);
});

test("already handled preferences have no duplicate save action on brief acknowledgements", async t => {
  const { memoryReplies } = await load(t, "memory");
  const request = { type:"user", seq:1, payload:{ memory:{ action:"saved" } } };
  const ack = { type:"result", seq:3, payload:{ text:"好的" } };
  assert.deepEqual([...memoryReplies([request, {type:"memory_context", seq:2, payload:{}}, ack])], [3]);
  assert.equal(memoryReplies([request, {type:"tool", seq:2, payload:{}}, ack]).size, 0);
  assert.equal(memoryReplies([{...request, payload:{...request.payload, queued:true}},ack]).size,0);
  assert.equal(memoryReplies([request,{...ack,payload:{text:"结果".repeat(128)}}]).size,0);
  assert.equal(memoryReplies([{...request,payload:{memory:{action:"failed"}}},ack]).size,0);
  assert.equal(memoryReplies([{...request,payload:{memory:{action:"inferred",with_question:true}}},ack]).size,0);
  assert.equal(memoryReplies([{...request,payload:{memory:{action:"inferred"}}},ack]).size,1);
});

test("a preference links to its exact revision without putting personal text in the URL", async t => {
  const { memoryHref, PreferenceLink, MemoryContext, MemoryActivity } = await load(t, "memory");
  const html = (component, props) => renderToStaticMarkup(createElement(component, props));
  const item = { id: "private/one?", updated: 42, title: "先说风险", reason: "delivery" };
  assert.equal(memoryHref("#/memory", item), "#/memory?item=private%2Fone%3F&v=42");
  assert.equal(memoryHref("#/memory", { id: "incomplete" }), "#/memory");
  assert.equal(html(PreferenceLink, { count: 0, href: "#/preferences" }), "");
  assert.match(html(PreferenceLink, { count: 3, href: "#/preferences" }), /我的偏好，共 3 条/);
  const content = html(MemoryContext, { href: "#/memory", items: [
    item, { id: "gone", updated: 10, reason: "product" },
    { id: "link", updated: 10, title: "外部", linked: true }, { id: "legacy", updated: 11, title: "旧版" }
  ] });
  assert.match(content, /href="#\/memory\?item=private%2Fone%3F&amp;v=42">先说风险<\/a>.*交付进展/);
  assert.doesNotMatch(content, /item=(?:gone|link)|产品体验|item=先说风险/);
  assert.match(content, /item=legacy.*旧版/);
  const usage = { task: "topic", updated: 42, count: 2, at: 8000 };
  const props = { href: id => "#/session?id=" + id, stamp: String, updated: 42 };
  assert.equal(html(MemoryActivity, props), "");
  assert.equal(html(MemoryActivity, { ...props, updated: 43, usage }), "");
  assert.match(html(MemoryActivity, { ...props, usage }), /7 天内附带 2 次.*#\/session\?id=topic.*8000/);
  const href = (id, seq) => "#/session?id=" + encodeURIComponent(id) + (seq ? "&event=" + seq : "");
  const recent = { ...usage, task: "topic?old", reason: "product", reply: 19 };
  assert.match(html(MemoryActivity, { ...props, href, usage: recent }), /topic%3Fold&amp;event=19">查看当时的答复.*产品体验 · 8000/);
  for (const reply of [-5, "2", 0, 2.9, Infinity, undefined]) {
    const chat = html(MemoryActivity, { ...props, href, usage: { ...recent, reply, reason: "constructor" } });
    assert.match(chat, /查看最近的对话/);
    assert.doesNotMatch(chat, /event=|constructor|产品体验/);
  }
});
