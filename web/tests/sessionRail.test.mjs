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
    const { ChoiceMenu } = await server.ssrLoadModule("/src/packages/model-picker/index.tsx");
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
    const renderTabs = (choices, tabs, value) => renderToStaticMarkup(createElement(ProjectTabs, { choices, tabs, value, Menu: ChoiceMenu }));
    const markup = renderTabs([], missing, choices[2]);
    assert.match(markup, /全部项目/);
    assert.match(markup, /aria-pressed="true"[^>]*><bdi>手册/);
    const named = { key: "manual", name: "手册 · 家", detail: "手册 · 家 · /work/手册",
      menu: { label: "手册", detail: "家 · /work/手册" } };
    const picker = renderTabs([named, archive], [named]);
    assert.doesNotMatch(picker, /<select|<dialog/);
    assert.match(picker, /aria-label="选择项目"[^>]*aria-haspopup="dialog" aria-expanded="false"/);
    assert.doesNotMatch(renderTabs(initial, initial), /project-menu/);
    function menuFor(choices, tabs, value) {
      let menu;
      renderToStaticMarkup(createElement(ProjectTabs, { choices, tabs, value, onChange: item => { picked = item; },
        Menu: props => { menu = props; return null; } }));
      return menu;
    }
    let picked;
    const overflow = menu => menu.choices.map(row => row.value);
    const first = menuFor(choices, initial);
    assert.deepEqual(overflow(first), ["手册"]);
    assert.equal(first.searchLabel, undefined);
    first.onChange("手册");
    assert.equal(picked, choices[2]);
    first.onChange("removed");
    assert.equal(picked, choices[2]); // An unavailable item must not clear the current filter.
    assert.deepEqual(overflow(menuFor(choices, tabs, choices[2])), ["官网"]);
    const fromArchive = menuFor([...initial, archive, named], [initial[0], archive], archive);
    assert.deepEqual(overflow(fromArchive), ["官网", "manual"]);
    assert.deepEqual(fromArchive.choices[1], { value: "manual", label: "手册", detail: "家 · /work/手册" });
    const many = Array.from({ length: 8 }, (_, i) => ({ key: String(i), name: "项目 " + i }));
    assert.equal(menuFor(many, many.slice(0, 2)).searchLabel, "搜索项目、电脑或路径");
    const { SessionRail } = await server.ssrLoadModule("/src/components/SessionList.tsx");
    const entry = { id: "guide", title: "文档勘误", state: "idle", updatedAt: new Date().toISOString() };
    const past = { ...entry, id: "past", title: "其他目录的记录", state: "stopped", hidden: false, node: "dev" };
    const sessions = { entries: [entry], allEntries: [entry, past], projectEntries: [entry], projects: { choices, tabs, value: choices[2] },
      origin: "manual", display: { value: { groupSize: 8 } } };
    const rail = renderToStaticMarkup(createElement(SessionRail, { sessions, onNewSession() {} }));
    assert.match(rail, /会话来源.*按项目筛选.*今天.*文档勘误/);
    assert.match(rail, /aria-label="选择项目"[^>]*aria-haspopup="dialog"/);
    assert.doesNotMatch(rail, /会话排列方式/);
    assert.match(rail, /aria-expanded="false"[^>]*>.*历史会话/);
    assert.doesNotMatch(rail, /其他目录的记录/);
    const single = menuFor([named, archive], [named]);
    assert.deepEqual(single.choices, []);
    assert.match(renderToStaticMarkup(single.footer()), /aria-expanded="false".*显示更早项目（1）/);
    const older = menuFor([archive, { key: "dormant", name: "旧手册", menuOnly: true }], []);
    assert.deepEqual(older.choices, []);
    assert.match(renderToStaticMarkup(older.footer()), /显示更早项目（2）/);
    assert.deepEqual(keys(projectShortcuts([archive, ...choices], ["history", "小刺"])), ["小刺", "官网"]);
    const { SessionPicker } = await server.ssrLoadModule("/src/components/SessionList.tsx");
    const history = renderToStaticMarkup(createElement(SessionPicker, { sessions, initial: "历史", browseByTouch: true }));
    assert.match(history, /其他目录的记录/);
    assert.doesNotMatch(history, /按项目筛选|文档勘误/);
  } finally { await server.close(); }
});

test("workspace, child tasks and outside windows share one project without losing their own locations", async () => {
  const server = await createServer({ configFile: false, esbuild: { jsx: "automatic" },
    server: { middlewareMode: true, hmr: false, watch: null, ws: false }, optimizeDeps: { noDiscovery: true } });
  try {
    const { useSessions } = await server.ssrLoadModule("/src/components/useSessions.ts");
    const { ProjectTabs, selectedProject } = await server.ssrLoadModule("/src/packages/project-tabs/index.tsx");
    const { ChoiceMenu } = await server.ssrLoadModule("/src/packages/model-picker/index.tsx");
    const { classifyWindows } = await server.ssrLoadModule("/src/packages/origin/index.tsx");
    const { filterSessions, sessionProjects } = await server.ssrLoadModule("/src/lib/sessionList.ts");
    const updated_at = new Date().toISOString();
    const main = { node: "dev", workspace: "site", status: "running", updated_at };
    const tasks = ["codex", "claude-code", "agy", "t3", "traecli"].map(runtime => ({
      ...main, runtime, id: runtime, title: runtime, session_id: runtime, workdir: "/trees/" + runtime,
    }));
    tasks[0].children = [{ ...tasks[0], id: "child", session_id: "child", status: "queued" }];
    const root = "/disk/site";
    const ws = { name: "site", path: "/alias/site", project_root: root, worktree: true };
    const outside = { id: "one", session_id: "one", runtime: "codex", node: "dev", state: "idle",
      title: "Terminal", cwd: "/link/site/web", project_root: root, updated_at };
    const windows = [outside, { ...outside, id: "two", session_id: "codex", cwd: "/trees/codex" },
      { ...outside, id: "three", session_id: "three", cwd: "/other/site", project_root: "/other/site" },
      { ...outside, node: "office" }];
    function inspect(nodes, rows) {
      let state;
      function Rail() {
        state = useSessions(tasks, classifyWindows(tasks, rows), {}, nodes, { value: { groupSize: 8 } });
        return createElement(ProjectTabs, { ...state.projects, Menu: ChoiceMenu });
      }
      const markup = renderToStaticMarkup(createElement(Rail));
      return { ...state, markup };
    }
    const online = inspect([{ name: "dev", info: { workspaces: [ws] } }], windows);
    assert.equal(online.projects.choices.length, 3);
    assert.equal(online.markup.match(/aria-label="选择项目"/g).length, 1);
    assert.equal(online.projects.tabs.length, 2);
    const group = sessionProjects(online.allEntries).groups.get(JSON.stringify(["dev", root]));
    assert.deepEqual(group.items.map(row => row.id).sort(), [...tasks.map(t => t.id), "child", "x:dev:one", "x:dev:two"].sort());
    assert.equal(group.items.find(row => row.id === "x:dev:one").path, outside.cwd);
    assert.equal(group.items.find(row => row.id === "codex").path, "/trees/codex");
    assert.equal(filterSessions(group.items, "最近", ws.path).length, tasks.length + 1);
    assert.equal(filterSessions(group.items, "最近", root).length, group.items.length);
    assert.deepEqual(filterSessions(group.items, "最近", outside.cwd).map(row => row.id), ["x:dev:one"]);
    assert.ok(!online.manual.some(row => row.id === "x:dev:two"));
    assert.equal(ws.path, "/alias/site");

    const mirror = { ...windows[1], state: "working", project_root: "/trees/codex" };
    const catalog = inspect([{ name: "dev", info: { workspaces: [ws] } }], [mirror]);
    assert.equal(catalog.projects.choices.length, 1);
    assert.equal(catalog.projects.choices[0].key, group.key);
    assert.ok(catalog.allEntries.some(row => row.id === "x:dev:two")); // Search still knows the original node.
    const approval = inspect([{ name: "dev", info: { workspaces: [ws] } }], [{ ...mirror, state: "needs" }]);
    assert.equal(approval.projects.choices.length, 2);

    const old = inspect([{ name: "dev", info: { workspaces: [{ ...ws, project_root: undefined }] } }],
      [{ ...outside, project_root: undefined, cwd: ws.path }]);
    assert.equal(old.projects.choices.length, 1);
    assert.equal(old.markup, "");
    const offline = inspect([{ name: "dev", online: false }], []);
    assert.deepEqual(offline.projects.choices.map(choice => choice.name), ["site"]);
    const fallback = offline.projects.choices[0];
    const resolved = online.projects.choices.find(choice => choice.key === group.key);
    assert.equal(selectedProject(online.projects.choices, fallback), resolved);
    assert.equal(selectedProject(offline.projects.choices, resolved), fallback);
    // An unrelated namesake or an ambiguous split must not redirect a selection.
    const unrelated = online.projects.choices.find(choice => choice !== resolved);
    assert.equal(selectedProject([unrelated], fallback), fallback);
    const split = { ...fallback, key: "second" };
    const merged = { ...resolved, aliases: [fallback.key, split.key] };
    assert.equal(selectedProject([fallback, split], merged), merged);
  } finally { await server.close(); }
});
