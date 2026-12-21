import test from "node:test";
import assert from "node:assert/strict";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createServer } from "vite";

test("team shows open assignments, specialties and review targets without leaking closed work", async () => {
  const server = await createServer({
    configFile: false, esbuild: { jsx: "automatic" },
    server: { middlewareMode: true, hmr: false, watch: null },
    optimizeDeps: { noDiscovery: true },
  });
  try {
    const { AssistantTeam } = await server.ssrLoadModule("/src/components/AssistantTeam.tsx");
    const roles = [
      { id: "worker", name: "开发", kind: "worker", agent: "dev", available: true },
      { id: "review", name: "质量", kind: "reviewer", agent: "qa", available: true },
    ];
    const worker = { id: "one", role_id: "worker", title: "分页", state: "review", agent_title: "开发 · 性能", task_id: "first" };
    const notes = [
      worker,
      { ...worker, id: "two", state: "closed", title: "已关闭的旧工作" },
      { ...worker, id: "three", role_id: "review", review_of: "one", agent_title: "质量", title: "检查", task_id: "" },
    ];
    const render = overrides => renderToStaticMarkup(createElement(AssistantTeam, {
      roles, notes, draft() {}, peek() {}, disabled: false, ...overrides,
    }));
    const markup = render({});
    assert.match(markup, /待验收 · 性能 · 分页/);
    assert.match(markup, /只读复核/);
    assert.match(markup, /disabled=""[^>]*>待验收 · 检查 → 分页/);
    assert.equal(markup.match(/1 项/g)?.length, 2);
    assert.doesNotMatch(markup, /已关闭的旧工作/);
    assert.match(markup, /起草团队任务/);
    assert.doesNotMatch(render({ draft: undefined }), /起草团队任务/);
    const empty = render({ roles: [] });
    assert.match(empty, /添加执行和复核角色/);
    assert.doesNotMatch(empty, /起草团队任务|分页/);
  } finally {
    await server.close();
  }
});
