import { Bot, ListTodo, MessageSquareText, Search, Sparkles, Sun } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { api, ApiError, subscribe } from "./api";
import { AgentsPage } from "./components/AgentsPage";
import { AgentPanel } from "./components/AgentPanel";
import { AssistantPage } from "./components/AssistantPage";
import { HandoffModal } from "./components/HandoffModal";
import { HomePage } from "./components/HomePage";
import { MessagesPage } from "./components/MessagesPage";
import { SearchModal } from "./components/SearchModal";
import { Sidebar } from "./components/Sidebar";
import { TasksPage } from "./components/TasksPage";
import { Hedgehog } from "./hedgehog/Hedgehog";
import { readMood } from "./hedgehog/mood";
import { isAgentTask } from "./lib/agents";
import type { Conversation, Counts, OutsideSession, Source, Task, TaskFilter, Template } from "./types";

const LABELS: Record<string, string> = {
  today: "今天", xiaoci: "小刺", inbox: "收件箱", messages: "消息", todo: "待办", journal: "日记", footprints: "足迹", health: "健康",
  subscriptions: "订阅", reimburse: "报销", bills: "账单", finance: "财务", home: "智能家居", camera: "摄像头",
  overview: "概览", apps: "应用", network: "路由 · 代理", tailscale: "Tailscale", events: "事件 · 告警",
  settings: "设置", shortcuts: "快捷键",
};

/** "#/todo?f=approvals&t=<id>" → { route: "todo", params } */
const parseHash = () => {
  const raw = location.hash.replace(/^#\/?/, "");
  const [path, query = ""] = raw.split("?");
  // Old bookmarks open a conversation with "/?v=…&c=…" and no hash: keep them on 消息.
  const search = new URLSearchParams(location.search);
  const fallback = search.has("c") || search.has("v") ? "messages" : "today";
  return { route: path || fallback, params: new URLSearchParams(query), raw };
};
const FILTERS: TaskFilter[] = ["active", "approvals", "done", "all"];

export default function App() {
  const [hash, setHash] = useState(parseHash);
  const route = hash.route;
  const [searchOpen, setSearchOpen] = useState(false);
  const [counts, setCounts] = useState<Counts | null>(null);
  const [jumpTo, setJumpTo] = useState<{ id: string; nonce: number; conv?: Conversation }>();
  // conv set = "交给 Agent" from a conversation; conv undefined = standalone 新建任务
  const [handoff, setHandoff] = useState<{ conv?: Conversation; template?: Template } | null>(null);
  const [agentReady, setAgentReady] = useState(false);
  const [sourceErrors, setSourceErrors] = useState<string[]>([]);
  // The agent whose live session is open in the side panel, on any page.
  const [peek, setPeek] = useState<string | null>(() => parseHash().params.get("agent"));
  const [agentTitles, setAgentTitles] = useState<Record<string, string>>({});
  // One fetch of the open tasks feeds both the rail's mood and the home page.
  // (tasks_active counts every open task, idle and failed too, so it can't tell "running".)
  const [taskFeed, setTaskFeed] = useState<{ tasks: Task[]; state: "loading" | "ok" | "off" | "error" }>({ tasks: [], state: "loading" });
  // Sessions you run yourself on each machine (null until the first answer).
  const [outside, setOutside] = useState<OutsideSession[] | null>(null);
  const loadWork = useCallback(() => {
    api.outside().then(setOutside).catch(() => {});
    return api.tasks("active")
      .then((tasks) => setTaskFeed({ tasks, state: "ok" }))
      .catch((e) => setTaskFeed((f) => ({ tasks: f.tasks, state: e instanceof ApiError && e.status === 503 ? "off" : "error" })));
  }, []);

  // Keep sidebar badges fresh on every page (one shared SSE connection).
  useEffect(() => {
    const load = () => api.counts().then(setCounts).catch(() => {});
    const loadNodes = () => api.nodes()
      .then((ns) => setAgentReady(ns.some((n) => n.online && (n.info?.workspaces.length ?? 0) > 0)))
      .catch(() => setAgentReady(false));
    const loadSources = () => api.sources()
      .then((ss: Source[]) => setSourceErrors(ss.filter((x) => x.state === "error").map((x) => x.name)))
      .catch(() => {});
    load(); loadNodes(); loadSources(); loadWork();
    api.agents().then((as) => setAgentTitles(Object.fromEntries(as.map((a) => [a.name, a.title || a.name])))).catch(() => {});
    let timer: ReturnType<typeof setTimeout> | undefined;
    const unsub = subscribe(() => { clearTimeout(timer); timer = setTimeout(() => { load(); loadWork(); }, 600); });
    const t = setInterval(() => { loadNodes(); loadSources(); loadWork(); }, 30_000);
    // Outside sessions change state without a page being told (no SSE in mock mode, or a lost tick).
    const o = setInterval(() => { if (document.visibilityState === "visible") api.outside().then(setOutside).catch(() => {}); }, 10_000);
    return () => { clearTimeout(timer); unsub(); clearInterval(t); clearInterval(o); };
  }, [loadWork]);

  useEffect(() => {
    // Links like #/xiaoci?agent=<task id> open the live panel; dropping the
    // parameter (back button) closes it.
    let had = parseHash().params.has("agent");
    const onHash = () => {
      const h = parseHash();
      setHash(h);
      const a = h.params.get("agent");
      if (a) setPeek(a);
      else if (had) setPeek(null);
      had = !!a;
    };
    window.addEventListener("hashchange", onHash);
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") { e.preventDefault(); setSearchOpen((o) => !o); }
    };
    window.addEventListener("keydown", onKey);
    return () => { window.removeEventListener("hashchange", onHash); window.removeEventListener("keydown", onKey); };
  }, []);

  const navigate = (k: string) => {
    location.hash = k === "agents" && counts?.workflow_waiting ? "/agents?tab=runs" : `/${k}`;
  };
  // Closing also drops ?agent= from the URL, so a reload doesn't reopen the panel.
  const closePeek = useCallback(() => {
    setPeek(null);
    const h = parseHash();
    if (h.params.has("agent")) {
      h.params.delete("agent");
      const q = h.params.toString();
      history.replaceState(null, "", `#/${h.route}${q ? `?${q}` : ""}`);
    }
  }, []);
  const onCounts = useCallback((c: Counts) => setCounts(c), []);
  const approvals = counts?.approvals ?? 0;
  const todoBadge = approvals || (counts?.tasks_active ?? 0);
  const notesNeeds = counts?.notes_needs ?? 0;
  const homeBadge = approvals + notesNeeds + (counts?.needs ?? 0);
  const f = hash.params.get("f");
  // The rail's hedgehog mirrors the home page; task details (failed / running) are home-only.
  const ts = taskFeed.tasks;
  const mood = readMood({
    approvals,
    notes: notesNeeds,
    plans: ts.filter((t) => t.team?.role === "lead" && t.team.phase === "plan_ready" && t.status !== "failed").length,
    failed: ts.filter((t) => t.status === "failed").length,
    running: ts.filter((t) => (t.status === "running" || t.status === "queued") && t.team?.role !== "main").length
      + (outside ?? []).filter((o) => o.state === "working").length,
    needs: counts?.needs ?? 0,
    mentions: counts?.mention ?? 0, sourceErrors,
  }).mood;
  const openConversation = (c: Conversation) => { navigate("messages"); setJumpTo({ id: c.id, nonce: Date.now(), conv: c }); };

  const tabs = [
    { key: "today", label: "今天", icon: Sun, badge: homeBadge },
    { key: "xiaoci", label: "小刺", icon: Sparkles, badge: notesNeeds, alert: notesNeeds > 0 },
    { key: "messages", label: "消息", icon: MessageSquareText, badge: counts?.needs ?? 0 },
    { key: "agents", label: "Agent", icon: Bot, badge: counts?.workflow_waiting ?? 0, alert: true },
    { key: "todo", label: "待办", icon: ListTodo, badge: todoBadge, alert: approvals > 0 },
  ];

  return (
    <div className={`app${peek ? " has-panel" : ""}`}>
      <Sidebar active={route} onNavigate={navigate} onSearch={() => setSearchOpen(true)} mood={mood}
        agents={ts.filter(isAgentTask)} outside={outside ?? []} agentTitles={agentTitles} peek={peek} onPeek={setPeek}
        workflowBadge={counts?.workflow_waiting ?? 0} homeBadge={homeBadge} xiaociBadge={notesNeeds} messageBadge={counts?.needs ?? 0} todoBadge={todoBadge} todoAlert={approvals > 0} />
      <main className="main">
        {route === "today" ? (
          <HomePage counts={counts} onCounts={onCounts} onOpenConversation={openConversation}
            tasks={taskFeed.tasks} tasksState={taskFeed.state} onRefreshTasks={loadWork} outside={outside ?? []}
            onOpenTask={(id) => navigate(`todo?t=${encodeURIComponent(id)}`)} onPeek={setPeek} agentTitles={agentTitles} onNavigate={navigate} />
        ) : route === "xiaoci" ? (
          <AssistantPage onPeek={setPeek} peek={peek}
            onCountsChanged={() => api.counts().then(setCounts).catch(() => {})} />
        ) : route === "messages" ? (
          <MessagesPage onCounts={onCounts} jumpTo={jumpTo} onJumped={() => setJumpTo(undefined)}
            agentReady={agentReady} onHandoff={(conv) => setHandoff({ conv })} />
        ) : route === "agents" ? (
          <AgentsPage templateID={hash.params.get("template")} conversation={hash.params.get("conversation")} onOpenConversation={openConversation} tasks={ts} onPeek={setPeek} section={hash.params.get("tab")} runID={hash.params.get("run")}
            onLaunch={(template) => setHandoff({ template })} />
        ) : route === "todo" ? (
          <TasksPage onCounts={onCounts} nav={hash.raw} onNewTask={() => setHandoff({})}
            initialFilter={f && (FILTERS as string[]).includes(f) ? (f as TaskFilter) : undefined}
            initialTask={hash.params.get("t") ?? undefined} />
        ) : (
          <div className="placeholder">
            <Hedgehog mood="sleepy" size={96} />
            <h2>{LABELS[route] ?? route}</h2>
            <p>{route === "settings" ? "设置还在路上，目前改 config.yaml" : "还在路上，小刺先打个盹"}</p>
          </div>
        )}
      </main>
      {peek && (
        <AgentPanel taskId={peek} onClose={closePeek} onOpen={setPeek} agentTitles={agentTitles} outside={outside}
          onOpenFull={(id) => { closePeek(); navigate(`todo?t=${encodeURIComponent(id)}`); }} />
      )}
      <nav className="tabbar" aria-label="主导航">
        {tabs.map(({ key, label, icon: Icon, badge, alert }) => (
          <button key={key} className={`tabbar-item${route === key ? " is-active" : ""}`} aria-current={route === key ? "page" : undefined}
            onClick={() => navigate(key)}>
            <span className="tabbar-icon">
              <Icon size={20} strokeWidth={1.8} />
              {badge ? <span className={`tabbar-badge${alert ? " is-alert" : ""}`}>{badge > 99 ? "99+" : badge}</span> : null}
            </span>
            <span>{label}</span>
          </button>
        ))}
        <button className="tabbar-item" onClick={() => setSearchOpen(true)}>
          <span className="tabbar-icon"><Search size={20} strokeWidth={1.8} /></span>
          <span>搜索</span>
        </button>
      </nav>
      <SearchModal
        open={searchOpen}
        onClose={() => setSearchOpen(false)}
        onPick={(h) => { setSearchOpen(false); navigate("messages"); setJumpTo({ id: h.conversation_id, nonce: Date.now() }); }}
      />
      {handoff && (
        <HandoffModal conv={handoff.conv} template={handoff.template}
          onRun={(id) => { setHandoff(null); navigate(`agents?run=${encodeURIComponent(id)}`); }} onClose={() => setHandoff(null)}
          onCreated={(t) => { setHandoff(null); navigate(`todo?t=${encodeURIComponent(t.id)}`); }} />
      )}
    </div>
  );
}
