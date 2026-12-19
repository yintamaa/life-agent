import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "vite";

test("separate automation before grouping, including legacy and pinned sessions", async () => {
  const server = await createServer({ configFile: false, esbuild: { jsx: "automatic" },
    server: { middlewareMode: true, hmr: false, watch: null }, optimizeDeps: { noDiscovery: true } });
  try {
    const { byOrigin, originLabels } = await server.ssrLoadModule("/src/packages/origin/index.tsx");
    assert.deepEqual(originLabels, { manual: "手动发起", automatic: "自动发起", all: "全部" });
    const rows = [{ id: 1, team: { auto_start: true } }, { id: 2, automatic: true, pinned: true }, { id: 3, automatic: false }];
    assert.deepEqual(byOrigin(rows, "all").map(t => t.id), [1, 2, 3]);
    assert.deepEqual(byOrigin(rows, "manual").map(t => t.id), [1, 3]);
    assert.deepEqual(byOrigin(rows, "automatic").map(t => t.id), [2]);
  } finally { await server.close(); }
});
