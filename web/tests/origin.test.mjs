import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "vite";

test("fold only children of visible parents, preserving orphans, cycles and direct hits", async () => {
  const server = await createServer({ configFile: false, esbuild: { jsx: "automatic" },
    server: { middlewareMode: true, hmr: false, watch: null }, optimizeDeps: { noDiscovery: true } });
  try {
    const { sessionBranches } = await server.ssrLoadModule("/src/packages/origin/index.tsx");
    const parent = { id: "lead" };
    const child = { id: "sub", parentId: "lead" };
    const nested = { id: "review", parentId: "sub" };
    const missing = { id: "note", parentId: "main" };
    const cycle = [{ id: "a", parentId: "b" }, { id: "b", parentId: "a" }];
    const rows = [nested, child, parent, missing, ...cycle];
    const all = sessionBranches(rows, rows);
    assert.deepEqual(all.roots, [parent, missing, ...cycle]);
    assert.deepEqual(all.children.get("lead"), [nested, child]);
    assert.deepEqual(sessionBranches([parent], rows).children.get("lead"), [nested, child]);
    assert.deepEqual(sessionBranches([child, nested], rows).roots, [child]);
    assert.deepEqual(sessionBranches([child], []).roots, [child]);
    const pinned = { ...child, pinned: true };
    const catalog = [parent, pinned, nested];
    assert.deepEqual(sessionBranches([parent], catalog).children.get("lead"), [pinned, nested]);
    const withPins = sessionBranches(catalog, catalog);
    assert.deepEqual(withPins.roots, [parent, pinned]);
    assert.deepEqual(withPins.children.get("sub"), [nested]);
    assert.deepEqual(sessionBranches([parent], [parent, { ...child, hidden: true }]).children.size, 0);
    assert.deepEqual(sessionBranches([child], [child, { ...parent, hidden: true }]).roots, [child]);
  } finally { await server.close(); }
});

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

test("manual sessions exclude delegated tasks, even with an inherited manual trigger or a missing parent", async () => {
  const server = await createServer({ configFile: false, esbuild: { jsx: "automatic" },
    server: { middlewareMode: true, hmr: false, watch: null }, optimizeDeps: { noDiscovery: true } });
  try {
    const { byOrigin } = await server.ssrLoadModule("/src/packages/origin/index.tsx");
    const rows = [
      { id: "lead", team: { role: "lead", auto_start: true } },
      { id: "sub", team: { role: "sub" }, parent_id: "lead", automatic: false, pinned: true },
      { id: "note", team: { role: "note" }, parent_id: "main" },
      { id: "orphan", parent_id: "gone" },
      { id: "legacy", team: { role: "sub" } },
      { id: "ordinary", title: "subagent" },
    ];
    assert.deepEqual(byOrigin(rows, "manual").map(row => row.id), ["lead", "ordinary"]);
    assert.deepEqual(byOrigin(rows, "automatic").map(row => row.id), ["sub", "note", "orphan", "legacy"]);
    assert.deepEqual(byOrigin(rows, "all"), rows);
  } finally { await server.close(); }
});

test("only exact native matches are folded, with pending requests and original windows still reachable", async () => {
  const server = await createServer({ configFile: false, esbuild: { jsx: "automatic" },
    server: { middlewareMode: true, hmr: false, watch: null }, optimizeDeps: { noDiscovery: true } });
  try {
    const { byOrigin, classifyWindows } = await server.ssrLoadModule("/src/packages/origin/index.tsx");
    const { workMessages } = await server.ssrLoadModule("/src/lib/workMessages.ts");
    for (const runtime of ["codex", "claude-code", "agy", "t3", "traecli"]) {
      const root = { id: "root", runtime, node: "mac", session_id: "root-id", title: "same", status: "running" };
      const child = { ...root, id: "child", parent_id: "root", session_id: "child-id", status: "failed" };
      const tasks = [root, child, { ...root, id: "new", session_id: "" }];
      const native = { ...root, id: "native", state: "working" };
      const windows = [
        native, { ...native, id: "sub-window", session_id: "child-id" },
        { ...native, id: "remote", node: "other" }, { ...native, id: "other-tool", runtime: "other" },
        { ...native, id: "new-window", session_id: "" },
      ];
      const classified = classifyWindows(tasks, windows);
      const older = classifyWindows([{ ...root, children: [child] }], [windows[1]]);
      assert.deepEqual(byOrigin(older, "manual"), []);
      assert.equal(older[0].automatic, true);
      assert.deepEqual(byOrigin(classified, "manual").map(row => row.id), ["remote", "other-tool", "new-window"]);
      // The failed child cannot stop a later turn running in the native window.
      assert.deepEqual(byOrigin(classified, "automatic").map(row => row.id), ["sub-window"]);
      assert.deepEqual(byOrigin(classified, "all").map(row => row.id), ["sub-window", "remote", "other-tool", "new-window"]);
      assert.deepEqual(classified.map(row => row.managedBy), ["root", undefined, undefined, undefined, undefined]);
      assert.equal(byOrigin(classifyWindows([], windows), "manual").length, windows.length);
      const waiting = classifyWindows(tasks, [
        { ...native, state: "needs" }, { ...windows[1], control: { pending: [{ id: "approval" }] } },
      ]);
      assert.equal(byOrigin(waiting, "manual")[0].id, "native");
      assert.equal(byOrigin(waiting, "automatic")[0].id, "sub-window");
      assert.equal(waiting[0].managedBy, root.id);
      assert.deepEqual(byOrigin(waiting, "all"), waiting);
      const activity = workMessages([root, child], [classified[0], ...waiting]);
      assert.deepEqual(activity.map(row => row.kind), ["running", "failed", "question", "question"]);
      assert.deepEqual(activity.filter(row => row.automatic).map(row => row.id), ["child", "x:mac:sub-window"]);
    }
  } finally { await server.close(); }
});

test("only an unambiguous live owner can replace a native stop, including older team children", async t => {
  const server = await createServer({ configFile: false, esbuild: { jsx: "automatic" },
    server: { middlewareMode: true, hmr: false, watch: null }, optimizeDeps: { noDiscovery: true } });
  t.after(() => server.close());
  const { classifyWindows, byOrigin } = await server.ssrLoadModule("/src/packages/origin/index.tsx");
  const task = { id: "task", node: "mac", runtime: "codex", session_id: "thread", status: "running" };
  const native = { ...task, id: "native", state: "working" };
  const parent = { ...task, id: "parent", session_id: "parent-thread", children: [task] };
  for (const rows of [[task], [parent], [parent, task], [{ ...task, status: "waiting_approval" }]]) {
    const windows = classifyWindows(rows, [native]);
    assert.equal(windows[0].managedBy, task.id);
    for (const origin of ["manual", "automatic", "all"]) assert.deepEqual(byOrigin(windows, origin), []);
  }
  for (const status of ["queued", "cancelled", "idle", "failed", "done"]) {
    const [window] = classifyWindows([parent, { ...task, status }], [native]);
    assert.equal(window.managedBy, undefined);
    assert.equal(byOrigin([window], "all").length, 1);
    assert.equal(byOrigin([window], "manual").length, 1);
  }
  const duplicate = classifyWindows([task, { ...task, id: "other" }], [native]);
  assert.equal(duplicate[0].managedBy, undefined);
  assert.equal(byOrigin(duplicate, "all").length, 1);
  const past = classifyWindows([{ ...task, status: "idle" }], [{ ...native, state: "stopped" }]);
  assert.equal(byOrigin(past, "all").length, 1);
  assert.equal(byOrigin(past, "manual").length, 0);
});
