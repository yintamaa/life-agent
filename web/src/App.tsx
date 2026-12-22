import { deskPreview } from "./lib/deskPreview";
import { buildTodayQueue, useSoftKeyboardOpen, type FeedState } from "./packages/desk";
import { readPreferences } from "./packages/preferences";
import { SettingsPage } from "./components/SettingsPage";
import { ActionDialog } from "./packages/controls";
import { Grid2X2, Plus, X, Settings, BookOpen, GitPullRequest, Bot, ListTodo, MessageSquareText, Search, Sparkles, Sun } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api, ApiError, subscribe } from "./api";
import { MemoryPage } from "./components/Knowledge";
import { DeveloperPage } from "./components/DeveloperPage";
import { AgentsPage } from "./components/AgentsPage";
import { AgentPanel } from "./components/AgentPanel";
import { AssistantPage } from "./components/AssistantPage";
import { HandoffModal } from "./components/HandoffModal";
import { PersonalPage } from "./components/PersonalPage";
import { HomePage } from "./components/HomePage";
import { MessagesPage } from "./components/MessagesPage";
import type { PickerPosition } from "./components/SessionList";
import { SearchModal } from "./components/SearchModal";
import { Sidebar } from "./components/Sidebar";
import { readMood } from "./hedgehog/mood";
import { useSessions } from "./components/useSessions";
import type { SessionFilter } from "./lib/sessionList";
import type { Approval, AssistantState, Conversation, Counts, NodeStatus, OutsideSession, Source, Task, Template } from "./types";

function navigationTabs(counts: Counts | null, homeBadge = 0, notesNeeds = 0) {
  return [
    { key: "today", label: "今天", icon: Sun, badge: homeBadge },
    { key: "xiaoci", label: "小刺", icon: Sparkles, badge: notesNeeds, alert: notesNeeds > 0 },
    { key: "personal", label: "待办", icon: ListTodo, badge: 0 },
    { key: "messages", label: "消息", icon: MessageSquareText, badge: counts?.needs ?? 0 },
    { key: "agents", label: "Agent", icon: Bot, badge: counts?.workflow_waiting ?? 0, alert: true },
    { key: "memory", label: "记忆", icon: BookOpen, badge: counts?.memory_pending ?? 0 },
    { key: "dev", label: "研发", icon: GitPullRequest, badge: counts?.dev_pending ?? 0 },
    { key: "settings", label: "设置", icon: Settings, badge: 0 },
  ];
}
const pages = navigationTabs(null).filter(tab => tab.key !== "settings");

// Older notifications and bookmarks still use #/todo?t=<id>.
const parseHash = () => {
  const raw = location.hash.replace(/^#\/?/, "");
  const [path, query = ""] = raw.split("?");
  // Old bookmarks open a conversation with "/?v=…&c=…" and no hash: keep them on 消息.
  const search = new URLSearchParams(location.search);
  const fallback = search.has("c") || search.has("v") ? "messages" : "";
  const params = new URLSearchParams(query);
  if (path === "todo") {
    const id = params.get("t");
    if (id) return { route: "session", params: new URLSearchParams({ id }) };
    return { route: "today", params };
  }
  return { route: path || fallback, params };
};

export default function App() {
  const [preferences, setPreferences] = useState(() => readPreferences(pages));
  const [hash, setHash] = useState(parseHash);
  const softKeyboard = useSoftKeyboardOpen();
  const [search, setSearch] = useState<"消息" | SessionFilter | null>(() =>
    history.state?.sessionPicker ? (history.state.sessionPickerFilter || "最近") : null);
  // Android WebView delegates system Back to browser history. Give the
  // full-screen picker its own entry without replacing the underlying route.
  // Keep only the latest return position in memory. Don't persist search terms in URLs or history.
  const [returnTo, setReturnTo] = useState<{ key: number; position: PickerPosition }>();
  const browseSessions = (initial: SessionFilter = "最近") => {
    if (matchMedia("(pointer: coarse)").matches && !history.state?.sessionPicker) {
      history.pushState({ sessionPicker: Date.now(), sessionPickerFilter: initial }, "");
    }
    setSearch(initial);
  };
  const closeSearch = () => {
    if (history.state?.sessionPicker) history.back();
    else setSearch(null);
  };
  useEffect(() => {
    const restore = () => {
      setHash(parseHash());
      setSearch(history.state?.sessionPicker ? (history.state.sessionPickerFilter || "最近") : null);
    };
    window.addEventListener("popstate", restore);
    return () => window.removeEventListener("popstate", restore);
  }, []);
  const [hubError, setHubError] = useState("");
  const [counts, setCounts] = useState<Counts | null>(null);
  const [jumpTo, setJumpTo] = useState<{ id: string; nonce: number; conv?: Conversation }>();
  // conv set = "交给 Agent" from a conversation; conv undefined = standalone 新建任务
  const [handoff, setHandoff] = useState<{ personalID?: string; conv?: Conversation; template?: Template; instruction?: string } | null>(null);
  const [emptyNodes, setEmptyNodes] = useState(false);
  const [nodes, setNodes] = useState<NodeStatus[]>([]);
  const agentReady = nodes.some(n => n.online && (n.info?.workspaces?.length ?? 0) > 0);
  const [sourceErrors, setSourceErrors] = useState<string[]>([]);
  const session = hash.route === "session" ? hash.params.get("id") : null;
  const preview = hash.params.get("agent");
  const peek = preview && preview !== session ? preview : null;
  const [agentTitles, setAgentTitles] = useState<Record<string, string>>({});

  // Four independent work feeds shared by badges, mood and Today so counts never drift.
  const [taskFeed, setTaskFeed] = useState<{ tasks: Task[]; state: FeedState }>({ tasks: [], state: "loading" });
  const [approvalsFeed, setApprovalsFeed] = useState<{ items: Approval[]; state: FeedState }>({ items: [], state: "loading" });
  const [assistantFeed, setAssistantFeed] = useState<{ data: AssistantState | undefined; state: FeedState }>({ data: undefined, state: "loading" });
  const [outsideFeed, setOutsideFeed] = useState<{ items: OutsideSession[] | null; state: FeedState }>({ items: null, state: "loading" });

  // Older periodic responses must not overwrite newer snapshots.
  const outsideSeq = useRef(0);
  const tasksSeq = useRef(0);
  const approvalsSeq = useRef(0);
  const assistantSeq = useRef(0);

  const refreshOutside = useCallback(async () => {
    const seq = ++outsideSeq.current;
    try {
      const list = await api.outside();
      if (seq === outsideSeq.current) setOutsideFeed({ items: list, state: "ok" });
    } catch (e) {
      if (seq !== outsideSeq.current) return;
      const off = e instanceof ApiError && e.status === 503;
      setOutsideFeed(prev => ({ items: off ? [] : prev.items, state: off ? "off" : "error" }));
    }
  }, []);

  const refreshTasks = useCallback(async () => {
    const seq = ++tasksSeq.current;
    try {
      const [manual, automatic] = await Promise.all([api.tasks("active", "manual"), api.tasks("active", "automatic")]);
      if (seq === tasksSeq.current) setTaskFeed({ tasks: [...manual, ...automatic], state: "ok" });
    } catch (e) {
      if (seq !== tasksSeq.current) return;
      const off = e instanceof ApiError && e.status === 503;
      setTaskFeed(prev => ({ tasks: off ? [] : prev.tasks, state: off ? "off" : "error" }));
    }
  }, []);

  const refreshApprovals = useCallback(async () => {
    const seq = ++approvalsSeq.current;
    try {
      const list = await api.approvals(true);
      if (seq === approvalsSeq.current) setApprovalsFeed({ items: list.filter(x => x.status === "pending"), state: "ok" });
    } catch (e) {
      if (seq !== approvalsSeq.current) return;
      const off = e instanceof ApiError && e.status === 503;
      setApprovalsFeed(prev => ({ items: off ? [] : prev.items, state: off ? "off" : "error" }));
    }
  }, []);

  const refreshAssistant = useCallback(async () => {
    const seq = ++assistantSeq.current;
    try {
      const data = await api.assistant();
      if (seq === assistantSeq.current) setAssistantFeed({ data, state: "ok" });
    } catch (e) {
      if (seq !== assistantSeq.current) return;
      const off = e instanceof ApiError && e.status === 503;
      // Preserve last assistant snapshot on transient 500 so notes don't silently vanish.
      setAssistantFeed(prev => ({ data: off ? undefined : prev.data, state: off ? "off" : "error" }));
    }
  }, []);

  const loadWork = useCallback(() => {
    void refreshOutside();
    void refreshApprovals();
    void refreshAssistant();
    return refreshTasks();
  }, [refreshOutside, refreshApprovals, refreshAssistant, refreshTasks]);

  // Keep sidebar badges fresh on every page (one shared SSE connection).
  useEffect(() => {
    let latest = 0;
    const load = async () => {
      const seq = ++latest;
      try {
        const next = await api.counts();
        if (seq !== latest) return;
        setCounts(next);
        setHubError("");
      } catch (error) {
        if (seq !== latest) return;
        setHubError(error instanceof ApiError ? `工作台数据读取失败（HTTP ${error.status}）` : "无法连接本地服务");
      }
    };
    const loadNodes = () => api.nodes().then(list => {
      setNodes(list); setEmptyNodes(list.length === 0);
    }).catch(() => { setNodes([]); setEmptyNodes(false); });
    const loadSources = () => api.sources()
      .then((ss: Source[]) => setSourceErrors(ss.filter((x) => x.state === "error").map((x) => x.name)))
      .catch(() => {});
    load(); loadNodes(); loadSources(); loadWork();
    api.agents().then((as) => setAgentTitles(Object.fromEntries(as.map((a) => [a.name, a.title || a.name])))).catch(() => {});
    let timer: ReturnType<typeof setTimeout> | undefined;
    const unsub = subscribe(() => { clearTimeout(timer); timer = setTimeout(() => { load(); loadWork(); }, 600); });
    const t = setInterval(() => { load(); loadNodes(); loadSources(); loadWork(); }, preferences.refreshSeconds * 1000);
    // Outside sessions change state without a page being told (no SSE in mock mode, or a lost tick).
    const o = setInterval(() => { if (document.visibilityState === "visible") void refreshOutside(); }, 10_000);
    return () => { latest++; clearTimeout(timer); unsub(); clearInterval(t); clearInterval(o); };
  }, [loadWork, refreshOutside, preferences.refreshSeconds]);

  useEffect(() => {
    const onHash = () => setHash(parseHash());
    window.addEventListener("hashchange", onHash);
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        if (handoff || document.querySelector('.new-session[aria-busy="true"]')) return;
        if (history.state?.sessionPicker) return history.back();
        setSearch(o => o ? null : (parseHash().route || preferences.start) === "messages" ? "消息" : "最近");
      }
    };
    window.addEventListener("keydown", onKey);
    return () => { window.removeEventListener("hashchange", onHash); window.removeEventListener("keydown", onKey); };
  }, [preferences.start, handoff]);

  const navigate = (k: string) => {
    location.hash = k === "agents" && counts?.workflow_waiting ? "/agents?tab=runs" : `/${k}`;
  };
  // Push a distinct entry for each selection, including previews. Only go back
  // from a page we pushed ourselves; pasted deep links must stay in the app.
  const visit = (target: string, extraState?: Record<string, unknown>) => {
    if (target === location.hash) return;
    history.pushState({ sessionFrom: location.hash, ...extraState }, "", target);
    setHash(parseHash());
  };
  const openFull = (id: string) => visit(`#/session?id=${encodeURIComponent(id)}`);
  const openNote = (noteId: string) => visit(`#/xiaoci?note=${encodeURIComponent(noteId)}`);
  const closeDetail = useCallback(() => {
    const from = history.state?.sessionFrom;
    const { route, params } = parseHash();
    const panel = params.has("agent");
    params.delete("agent");
    if (typeof from === "string" && (!panel || !new URLSearchParams(from.split("?")[1]).has("agent"))) {
      history.back();
      return;
    }
    const base = panel ? `#/${route}${params.size ? "?" + params : ""}` : "#/today";
    history.replaceState(null, "", base);
    setHash(parseHash());
  }, []);
  const openPreview = (id: string) => {
    if (id === session) {
      if (peek) closeDetail();
      return;
    }
    const { route, params } = parseHash();
    const switchingPreview = params.has("agent");
    params.set("agent", id);
    const target = `#/${route}?${params}`;
    if (switchingPreview) {
      // Keep original sessionFrom pointing back to Today so closing preview always pops to Today.
      history.replaceState({ ...history.state, previewToken: Date.now() }, "", target);
      setHash(parseHash());
    } else {
      visit(target, { previewToken: Date.now() });
    }
  };
  // Rows in the rail and on Today mix independent sessions and delegated work.
  const openRow = (id: string) => {
    if (id === peek) return closeDetail();
    const task = taskFeed.tasks.find(t => t.id === id);
    if (task?.parent_id || task?.team?.role === "note" || task?.team?.role === "sub") openPreview(id);
    else openFull(id);
  };
  const onCounts = useCallback((c: Counts) => setCounts(c), []);

  const ts = taskFeed.tasks;
  const outside = outsideFeed.items;
  const sessions = useSessions(ts, outside, agentTitles, nodes);
  const needsNotes = useMemo(
    () => (assistantFeed.data?.notes ?? []).filter(n => n.state === "needs_user"),
    [assistantFeed.data],
  );
  const manualEntries = useMemo(() => sessions.allEntries.filter(a => !a.automatic), [sessions.allEntries]);
  const hiddenIds = useMemo(() => new Set(sessions.allEntries.filter(a => a.hidden).map(a => a.id)), [sessions.allEntries]);
  const todayQueue = useMemo(() => buildTodayQueue({
    approvals: approvalsFeed.items,
    notes: needsNotes,
    tasks: ts,
    outside,
    manualEntries,
    hiddenIds,
  }), [approvalsFeed.items, needsNotes, ts, outside, manualEntries, hiddenIds]);

  const notesNeeds = assistantFeed.state === "loading" ? (counts?.notes_needs ?? 0) : needsNotes.length;
  // Both default `/` and `/?ui=2` use the exact same Today decision count (excluding messages).
  const homeBadge = todayQueue.decisionCount;
  const mood = readMood({
    approvals: todayQueue.internalApprovalCount,
    notes: needsNotes.length,
    plans: todayQueue.decisions.filter(d => d.kind === "plan").length,
    failed: todayQueue.decisions.filter(d => d.kind === "failed").length,
    running: todayQueue.runningCount,
    needs: counts?.needs ?? 0,
    mentions: counts?.mention ?? 0,
    sourceErrors,
  }).mood;
  const openConversation = (c: Conversation) => { navigate("messages"); setJumpTo({ id: c.id, nonce: Date.now(), conv: c }); };

  const [more, setMore] = useState(false);
  const tabs = navigationTabs(counts, homeBadge, notesNeeds);
  const route = !hash.route ? preferences.start : session ? "session" : hash.route === "new" ? "new" : tabs.some((tab) => tab.key === hash.route) ? hash.route : "today";

  const primary = ["today", "xiaoci", "messages"];
  const extra = tabs.filter(tab => !primary.includes(tab.key));
  const currentExtra = extra.find(tab => tab.key === route);
  const extraBadge = extra.reduce((sum, tab) => sum + tab.badge, 0);
  const newSession = () => { setSearch(null); setMore(false); visit("#/new"); };
  const showSearch = () => setSearch(route === "messages" ? "消息" : "最近");
  return (
    <div className={`app${deskPreview ? " desk-v2" : ""}${peek ? " has-panel" : ""}${softKeyboard ? " has-soft-keyboard" : ""}`}>
      {hubError && <div role="alert" className="hub-error">{hubError}，数据可能不完整，正在重试</div>}
      <Sidebar groupSize={preferences.groupSize} active={route} onNavigate={navigate} onSearch={showSearch} mood={mood}
        sessions={sessions} onSessions={setSearch} onNewSession={newSession} peek={peek ?? session} onPeek={openRow}
        memoryBadge={counts?.memory_pending} devBadge={counts?.dev_pending} workflowBadge={counts?.workflow_waiting ?? 0} homeBadge={homeBadge} xiaociBadge={notesNeeds} messageBadge={counts?.needs ?? 0} approvalAlert={todayQueue.internalApprovalCount > 0} />
      {!session && <main className="main">
        {route === "new" ? (
          <HandoffModal newSession onClose={closeDetail} onRun={() => {}} onCreated={t => {
            loadWork();
            if (location.hash !== "#/new") return;
            sessions.setOrigin("manual");
            history.replaceState(history.state, "", "#/session?id=" + encodeURIComponent(t.id));
            setHash(parseHash());
          }} />
        ) : route === "settings" ? (
          <SettingsPage pages={pages} value={preferences} onChange={setPreferences}/>
        ) : route === "today" ? (
          <HomePage emptyNodes={emptyNodes} onPreview={openPreview} peek={peek} counts={counts} onCounts={onCounts} onOpenConversation={openConversation}
            tasks={taskFeed.tasks} tasksState={taskFeed.state}
            approvalsState={approvalsFeed.state}
            assistant={assistantFeed.data} assistantState={assistantFeed.state}
            outsideState={outsideFeed.state}
            todayQueue={todayQueue}
            onRefreshTasks={loadWork} sessions={sessions} onSessions={browseSessions}
            onOpenTask={openFull} onOpenNote={openNote} onPeek={openRow} onNavigate={navigate} />
        ) : route === "personal" ? (
          <PersonalPage delegate={item => setHandoff({ personalID: item.id, instruction: item.title })}
            openChat={id => { setJumpTo({ id, nonce: Date.now() }); navigate("messages"); }}
            openTask={openFull} />
        ) : route === "xiaoci" ? (
          <AssistantPage resume={hash.params.get("topic") === "current"} focusNote={hash.params.get("note") || undefined} onPeek={openPreview} peek={peek}
            onCountsChanged={() => { api.counts().then(setCounts).catch(() => {}); void refreshAssistant(); }} />
        ) : route === "messages" ? (
          <MessagesPage openChannels={hash.params.has("channels")} onCounts={onCounts} jumpTo={jumpTo} onJumped={() => setJumpTo(undefined)}
            agentReady={agentReady} onHandoff={(conv, instruction) => setHandoff({ conv, instruction })} />
        ) : route === "memory" ? (
          <MemoryPage />
        ) : route === "dev" ? (
          <DeveloperPage onPeek={openPreview} />
        ) : route === "agents" ? (
          <AgentsPage templateID={hash.params.get("template")} conversation={hash.params.get("conversation")} onOpenConversation={openConversation} tasks={ts} onPeek={openPreview} section={hash.params.get("tab")} runID={hash.params.get("run")}
            onLaunch={(template) => setHandoff({ template })} />
        ) : null}
      </main>}
      {/* Stable keys keep the same stream, scroll position and composer on expand/back. */}
      {[session, peek].map(id => id && (
        <AgentPanel key={id} full={id === session} taskId={id} displayTitle={sessions.alias(id)} refreshOutside={refreshOutside}
          onClose={closeDetail} onOpen={openPreview} onOpenFull={openFull} agentTitles={agentTitles} outside={outside} />
      ))}
      <nav className="tabbar" aria-label="主导航">
        {tabs.filter(tab => primary.includes(tab.key)).map(({ key, label, icon: Icon, badge, alert }) => (
          <button key={key} className={`tabbar-item${route === key ? " is-active" : ""}`} aria-current={route === key ? "page" : undefined}
            onClick={() => navigate(key)}>
            <span className="tabbar-icon">
              <Icon size={20} strokeWidth={1.8} />
              {badge ? <span className={`tabbar-badge${alert ? " is-alert" : ""}`}>{badge > 99 ? "99+" : badge}</span> : null}
            </span>
            <span>{label}</span>
          </button>
        ))}
        <button className={`tabbar-item${session || route === "new" ? " is-active" : ""}`} onClick={() => browseSessions("最近")}>
          <span className="tabbar-icon"><Search size={20} strokeWidth={1.8} /></span>
          <span>会话</span>
        </button>
        <button className={`tabbar-item${currentExtra ? " is-active" : ""}`} aria-label="更多页面" aria-haspopup="dialog" onClick={() => setMore(true)}>
          <span className="tabbar-icon"><Grid2X2 size={20}/>{!!extraBadge && <span className="tabbar-badge">{extraBadge}</span>}</span>
          <span>{currentExtra?.label ?? "更多"}</span>
        </button>
      </nav>
      {more && <ActionDialog title="更多页面" className="more-pages" busy={false} onDismiss={() => setMore(false)}>
        <header><strong>工作台</strong><button aria-label="关闭" onClick={() => setMore(false)}><X size={18}/></button></header>
        <nav>{extra.map(({ key, icon: Icon, label, badge }) =>
          <button key={key} aria-current={route === key ? "page" : undefined} onClick={() => { setMore(false); navigate(key); }}>
            <Icon size={19}/>{label}{!!badge && <span className="nav-badge">{badge}</span>}
          </button>)}
          <button onClick={() => { setMore(false); setSearch("消息"); }}><Search size={19}/>搜索消息</button>
        </nav>
        <button className="rail-create" onClick={newSession}><Plus size={18}/>新建会话</button>
      </ActionDialog>}
      {search && <SearchModal
        position={returnTo && returnTo.key === history.state?.sessionPicker ? returnTo.position : undefined}
        remember={position => {
          if (history.state?.sessionPicker) setReturnTo({ key: history.state.sessionPicker, position });
        }}
        onNew={newSession} mode={search} setMode={setSearch} sessions={sessions} selected={peek ?? session}
        onOpen={id => {
          if (history.state?.sessionPicker && (id === peek || (id === session && !peek))) return closeSearch();
          setSearch(null); openRow(id);
        }}
        onClose={closeSearch}
        onPick={(h) => {
          if (history.state?.sessionPicker && location.hash === "#/messages") closeSearch();
          else { setSearch(null); navigate("messages"); }
          setJumpTo({ id: h.conversation_id, nonce: Date.now() });
        }}
      />}
      {handoff && (
        <HandoffModal personalID={handoff.personalID} initialInstruction={handoff.instruction} conv={handoff.conv} template={handoff.template}
          onRun={(id) => { setHandoff(null); navigate(`agents?run=${encodeURIComponent(id)}`); }} onClose={() => setHandoff(null)}
          onCreated={(t) => {
            setHandoff(null);
            sessions.setOrigin("manual");
            loadWork();
            openFull(t.id);
          }} />
      )}
    </div>
  );
}
