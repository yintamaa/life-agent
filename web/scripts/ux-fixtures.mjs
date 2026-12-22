// Playwright installs this function in an isolated browser context before navigation.
// No fixture import, query parameter or build mode exists in the application.
export function installFixtures({ interceptPages = false } = {}) {
  const now = new Date().toISOString();
  const target = { node: "test", workspace: "project", runtime: "codex" };
  const agents = ["xiaoci", "helper"].map((name, i) => ({
    ...target, name, title: i ? "协作角色" : "小刺", available: true,
  }));
  const templates = [];
  const outside = [{ id: "claude:test", node: target.node, runtime: "claude-code", session_id: "test",
    title: "外部会话", cwd: "/tmp/project", where: "终端", state: "idle", updated_at: now, started_at: now }];
  window.uxFixtures = { agents, templates, outside };
  const task = (id, title, status) => ({
    ...target, id, title, status, instruction: title, session_id: id, created_at: now, updated_at: now,
    conversation_id: "", workdir: "", result: "", error: "", cost_usd: 0, pending_approvals: Number(status === "waiting_approval"),
  });
  const idle = task("t261119-d4e5f6", "任务记录", "idle");
  const pending = task("pending", "审批测试", "waiting_approval");
  const main = { ...task("main", "小刺", "idle"), team: { role: "main", generation: 1 } };
  const approval = { id: "approval", task_id: pending.id, task_title: pending.title, status: "pending",
    tool: "Read", input: "README.md", reason: "测试", created_at: now, expires_at: new Date(Date.now() + 3600000).toISOString() };
  const counts = { needs: 1, all: 1, unread: 1, mention: 1, group: 1, p2p: 0, alert: 0, noise: 0, fyi: 0, approvals: 1 };
  const chat = { id: "test:c1", source: "test", platform: "feishu", kind: "group", title: "测试会话", unread: 1,
    last_message_at: now, mentions: 1, needs_attention: true, can_send: false, last_preview: "测试消息", last_sender: "用户" };
  const todos = new Map();
  const get = {
    "/api/usage/quota": [],
    "/api/usage": { as_of: now, days: [now.slice(0, 10)], rows: [] },
    "/api/counts": counts, "/api/nodes": [{ name: target.node, online: true, last_seen: now,
      info: { name: target.node, workspaces: [{ name: target.workspace, path: "/tmp/project" }],
        runtimes: [{ name: "codex", version: "1" }, { name: "claude-code", version: "1" }] } }],
    "/api/agents": agents, "/api/templates": templates, "/api/tasks": [idle, pending], "/api/outside": outside,
    "/api/approvals": [approval], "/api/assistant": { main, agent: "xiaoci", agent_ready: true, queued: 0,
      notes: [{ id: "closed", main_id: main.id, task_id: idle.id, title: "已完成任务", state: "closed",
        agent: "helper", agent_title: "协作角色", done_when: [], checks: [], created_at: now, updated_at: now }] },
    "/api/sources": [{ id: "test", platform: "feishu", name: "测试来源", state: "ok", last_sync_at: now, counts },
      { id: "other", platform: "discord", name: "其他来源", state: "ok", last_sync_at: now }],
    "/api/conversations": [chat], "/api/priorities": { items: [], ai: false },
    "/api/session/models": { runtime: target.runtime, models: [] }, "/api/assistant/models": { runtime: target.runtime, models: [] },
    "/api/workflow-inbox": {}, "/api/device/info": {}, "/api/workflow-runs": [], "/api/connections": [],
    "/api/workflow-packs": [], "/api/message-rules": [], "/api/search": [],
  };
  if (interceptPages) Object.assign(get, {
    "/api/knowledge": { items: [{ id: "1", title: "会话恢复", kind: "经验", state: "active", body: "测试", updated: Date.now() }] },
    "/api/library": { items: [], total: 0, sources: [], groups: [] },
    "/api/dev": { sources: [], events: [{ id: "1", repo: "test/ui", title: "修复连接", kind: "issue", state: "notice", created: Date.now() }] },
    "/api/dev/deliveries": { profiles: [], runs: [] },
  });
  // The test server has no proxy. Playwright blocks all unhandled requests.
  const transport = window.fetch.bind(window);
  window.EventSource = undefined;
  window.fetch = async (path, init = {}) => {
    const { pathname, searchParams } = new URL(path, location.href);
    const method = init.method || "GET";
    if (interceptPages && pathname === "/api/personal-todos") {
      if (method === "POST") {
        const item = JSON.parse(init.body);
        todos.set(item.id, { ...item, revision: item.revision + 1, tasks: [] });
        return new Response(null, { status: 204 });
      }
      if (method === "GET") return Response.json([...todos.values()]);
    }
    if (method === "GET") {
      if (pathname === "/api/tasks" && searchParams.get("origin") === "automatic") return Response.json([]);
      if (pathname === "/api/tasks" && searchParams.get("origin") === "approvals") return Response.json([pending]);
      if (Object.hasOwn(get, pathname)) return Response.json(get[pathname]);
      if (pathname.endsWith("/events") || pathname.endsWith("/children")) return Response.json([]);
      for (const row of [main, idle, pending]) if (pathname === "/api/tasks/" + row.id) return Response.json(row);
      if (pathname.endsWith("/messages")) return Response.json([{ id: "1", conversation_id: chat.id,
        sender_name: "用户", text: chat.last_preview, type: "text", sent_at: now }]);
      if (pathname.startsWith("/api/conversations/")) return Response.json(chat);
    }
    if (method === "POST" && pathname.endsWith("/read")) return new Response(null, { status: 204 });
    if (interceptPages && pathname.startsWith("/api/")) return new Response(null, { status: 404 });
    return transport(path, init);
  };
}
