import test from "node:test";
import assert from "node:assert/strict";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createServer } from "vite";

test("goal progress preserves past assignments and distinguishes unchecked lessons", async () => {
  const server = await createServer({
    configFile: false, esbuild: { jsx: "automatic" },
    server: { middlewareMode: true, hmr: false, watch: null },
    optimizeDeps: { noDiscovery: true },
  });
  try {
    const { GoalPanel } = await server.ssrLoadModule("/src/packages/goal/controls.tsx");
    const render = (overrides, items = []) => renderToStaticMarkup(createElement(GoalPanel, {
      goal: {
        mode: "team", state: "done", target: "检查", notes: ["a", "b"],
        started_at: 1000, first_report: 9500, finished_at: 62000,
        assignments: [
          { id: "a", task_id: "first", role: "研发", title: "分页", model: "small", reason: "固定测试", outcome: "accepted", reworks: 1, tokens: 19 },
          { id: "b", task_id: "second", role: "质量", title: "检查边界", review_of: "a", outcome: "accepted" },
        ], ...overrides,
      }, items, openTask() {}, onControl() {},
    }));
    const done = render({lesson_review:"b"});
    assert.match(done, /1 项执行 · 1 项复核 · 返工 1 次/);
    assert.match(done, /研发 · small · 固定测试/);
    assert.match(done, /质量 → 分页/);
    assert.match(done, /已独立复核/);
    assert.match(done, /已上报 19 Token.*首次回报 9 秒.*总耗时 1 分 1 秒/);
    assert.match(render({}), /未经独立复核/);
    const candidate = render({ state: "candidate", evidence: "等待验收" });
    assert.match(candidate, /待落地.*放弃候选.*等待验收/);
    assert.doesNotMatch(candidate, /已交付|经验草稿|暂停调度/);
    assert.match(render({receipt:{version:"v1",entry:"主页",result:"成功",recovery:"已重试"}}), /v1 · 主页 · 成功 · 已重试/);
    const paused = render({state:"paused", assignments:undefined}, [{id:"a",title:"分页",status:"排队中"}]);
    assert.match(paused, /继续.*分页 · 排队中/);
    assert.doesNotMatch(paused, /经验草稿|small/);
  } finally {
    await server.close();
  }
});
