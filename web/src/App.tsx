import { PairingLink, PairingURL, buildDecisionQueue, readTodayToken, type FeedState } from "./packages/desk";
import { isAndroidApp } from "./lib/push";
import { workMessages } from "./lib/workMessages";
import { pairedPhone } from "./packages/phone";
import { inspectAgent } from "./packages/onboarding/checks";
import { deskPreview } from "./lib/deskPreview";
import { readPreferences } from "./packages/preferences";
import { SettingsPage, useWorkspaceSettings } from "./components/SettingsPage";
import { ActionDialog } from "./packages/controls";
import { Grid2X2, Plus, X, Settings, BookOpen, GitPullRequest, Bot, ListTodo, MessageSquareText, Search, Sparkles, Sun } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { api, ApiError, isMock, req, subscribe } from "./api";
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
import { RUNTIME_LABEL, isLead } from "./lib/task";
import { readMood } from "./hedgehog/mood";
import { useSessions } from "./components/useSessions";
import type { SessionFilter } from "./lib/sessionList";
import type { Conversation, Counts, NodeStatus, Note, OutsideSession, Source, Task, Template } from "./types";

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

function useLocalPairing() {
  const [available, setAvailable] = useState(false);
  useEffect(() => {
    if (isMock() || isAndroidApp() || pairedPhone()) return;
    let active = true;
    let retry: ReturnType<typeof setTimeout>;
    const check = () => req<{ pairing?: boolean }>("/api/device/info").then(info => {
      if (active) setAvailable(info.pairing === true);
    }).catch(() => { if (active) retry = setTimeout(check, 10000); });
    void check();
    return () => { active = false; clearTimeout(retry); };
  }, []);
  return available ? "/pairing?from=desk" : undefined;
}

export default function App() {
  const pairing = useLocalPairing();
  const [preferences, setPreferences] = useState(() => readPreferences(pages));
  const [hash, setHash] = useState(parseHash);
  const [todayToken, setTodayToken] = useState<string | undefined>(() => readTodayToken(history.state));
  const [search, setSearch] = useState<"消息" | SessionFilter | null>(() =>
    history.state?.sessionPicker ? "最近" : null);
  // Android WebView delegates system Back to browser history. Give the
  // full-screen picker its own entry without replacing the underlying route.
  // Keep only the latest return position in memory. Don't persist search terms in URLs or history.
  const [returnTo, setReturnTo] = useState<{ key: number; position: PickerPosition }>();
  const returnToRef = useRef(returnTo);
  returnToRef.current = returnTo;
  const saveTodayBeforeLeave = useRef<(() => void) | null>(null);
  const pushSessionPicker = (initial: SessionFilter = "最近") => {
    saveTodayBeforeLeave.current?.();
    if (matchMedia("(pointer: coarse)").matches && !history.state?.sessionPicker) {
      const base = history.state && typeof history.state === "object"
        ? { ...(history.state as Record<string, unknown>) }
        : {};
      delete base.todayToken;
      history.pushState({ ...base, sessionPicker: Date.now() }, "");
      setTodayToken(undefined);
    }
    setSearch(initial);
  };
  const browseSessions = () => pushSessionPicker("最近");
  const closeSearch = () => {
    if (history.state?.sessionPicker) history.back();
    else setSearch(null);
  };
  useEffect(() => {
    const restore = () => {
      setHash(parseHash());
      const pickerKey = history.state?.sessionPicker;
      const saved = returnToRef.current;
      setSearch(pickerKey ? (saved && saved.key === pickerKey ? saved.position.filter : "最近") : null);
      setTodayToken(readTodayToken(history.state));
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
  const agentReady = inspectAgent(nodes).state === "ready";
  const [sourceErrors, setSourceErrors] = useState<string[]>([]);
  const session = hash.route === "session" ? hash.params.get("id") : null;
  const preview = hash.params.get("agent");
  const peek = preview && preview !== session ? preview : null;
  const [agentTitles, setAgentTitles] = useState<Record<string, string>>({});
  // One fetch of the open tasks feeds both the rail's mood and the home page.
  // (tasks_active counts every open task, idle and failed too, so it can't tell "running".)
  const [taskFeed, setTaskFeed] = useState<{ tasks: Task[]; state: "loading" | "ok" | "off" | "error" }>({ tasks: [], state: "loading" });
  // Sessions you run yourself on each machine (null until the first answer).
  const [outside, setOutside] = useState<OutsideSession[] | null>(null);
  // An older periodic request must not overwrite a newly confirmed connection.
  const outsideSeq = useRef(0);
  const [outsideFailed, setOutsideFailed] = useState(false);
  const refreshOutside = useCallback(async () => {
    const seq = ++outsideSeq.current;
    try {
      const list = await api.outside();
      if (seq === outsideSeq.current) { setOutside(list); setOutsideFailed(false); }
    } catch { if (seq === outsideSeq.current) setOutsideFailed(true); }
  }, []);
  const taskSeq = useRef(0);
  const loadWork = useCallback(async () => {
    const seq = ++taskSeq.current;
    const outside = refreshOutside();
    try {
      const [manual, automatic] = await Promise.all([api.tasks("active", "manual"), api.tasks("active", "automatic")]);
      if (taskSeq.current !== seq) return;
      // The two recent feeds are capped. An older approval must remain actionable.
      const tasks = new Map([...manual, ...automatic].map(t => [t.id, t]));
      if (manual.length >= 100 || automatic.length >= 100) {
        for (const item of await api.tasks("active", "approvals")) tasks.set(item.id, item);
      }
      if (taskSeq.current === seq) setTaskFeed({ tasks: [...tasks.values()], state: "ok" });
    } catch (e) {
      if (taskSeq.current === seq) setTaskFeed(f => ({ tasks: f.tasks, state: e instanceof ApiError && e.status === 503 ? "off" : "error" }));
    }
    await outside;
  }, [refreshOutside]);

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
      setNodes(list); setEmptyNodes(inspectAgent(list).state !== "ready");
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
    const onHash = () => {
      setHash(parseHash());
      setTodayToken(readTodayToken(history.state));
    };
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

  // A detour through Settings should not unmount an unsent editor. Keep
  // just these two local editors, never a running submission or live session.
  const suspended = useRef<{ route: string; tool: string | null }>();
  const openSettings = (target: string) => {
    if (target === location.hash) return;
    if (route === "personal" || (route === "new" && !document.querySelector('.new-session[aria-busy="true"]'))) {
      suspended.current = { route, tool: hash.params.get("tool") };
    }
    history.pushState({ settingsFrom: location.hash }, "", target);
    setHash(parseHash());
  };
  const navigate = (k: string) => {
    if (k === "settings") {
      if (hash.route !== "settings") openSettings("#/settings");
      else if (history.state?.settingsFrom === "#/settings") history.back();
      else if (hash.params.size) {
        history.replaceState(history.state, "", "#/settings");
        setHash(parseHash());
      }
      return;
    }
    location.hash = k === "agents" && counts?.workflow_waiting ? "/agents?tab=runs" : `/${k}`;
  };
  // Push a distinct entry for each selection, including previews. Only go back
  // from a page we pushed ourselves; pasted deep links must stay in the app.
  const visit = (target: string) => {
    if (target === location.hash) return;
    const fromTodayToken = readTodayToken(history.state);
    history.pushState({ sessionFrom: location.hash, fromTodayToken }, "", target);
    setHash(parseHash());
    setTodayToken(undefined);
  };
  const openFull = (id: string) => visit(`#/session?id=${encodeURIComponent(id)}`);
  const closeDetail = useCallback(() => {
    const from = history.state?.sessionFrom;
    const fromTodayToken = typeof history.state?.fromTodayToken === "string" ? history.state.fromTodayToken : undefined;
    const { route, params } = parseHash();
    const panel = params.has("agent");
    params.delete("agent");
    if (typeof from === "string" && (!panel || !new URLSearchParams(from.split("?")[1]).has("agent"))) {
      history.back();
      return;
    }
    const base = panel ? `#/${route}${params.size ? "?" + params : ""}` : "#/today";
    history.replaceState(fromTodayToken ? { todayToken: fromTodayToken } : null, "", base);
    setHash(parseHash());
    setTodayToken(fromTodayToken);
  }, []);
  const openPreview = (id: string) => {
    if (id === session) {
      if (peek) closeDetail();
      return;
    }
    const { route, params } = parseHash();
    params.set("agent", id);
    visit(`#/${route}?${params}`);
  };
  // Rows in the rail and on Today mix independent sessions and delegated work.
  const openRow = (id: string) => {
    if (id === peek) return closeDetail();
    const task = taskFeed.tasks.find(t => t.id === id);
    if (task?.parent_id || task?.team?.role === "note" || task?.team?.role === "sub") openPreview(id);
    else openFull(id);
  };
  const onCounts = useCallback((c: Counts) => setCounts(c), []);
  const [knownNotes, setKnownNotes] = useState<Note[] | null>(null);
  const [todayDecisions, setTodayDecisions] = useState<number | null>(null);
  const onDecisionSync = useCallback((count: number, notes: Note[]) => {
    setTodayDecisions(count);
    setKnownNotes(notes);
  }, []);
  const approvals = counts?.approvals ?? 0;
  const notesNeeds = knownNotes ? knownNotes.filter(n => n.state === "needs_user").length : (counts?.notes_needs ?? 0);
  // The rail's hedgehog mirrors the home page; task details (failed / running) are home-only.
  const ts = taskFeed.tasks;
  const outsideState: FeedState = outside === null && !outsideFailed ? "loading" : outsideFailed ? "error" : "ok";
  const outsideNeeds = (outside ?? []).filter((o) => o.state === "needs").length;
  const fallbackBadge = (() => {
    if (knownNotes) {
      return approvals + buildDecisionQueue({
        approvals: [],
        notes: knownNotes,
        tasks: ts,
        outside: outside ?? [],
        runtimeLabels: RUNTIME_LABEL,
      }).length;
    }
    const failedAll = ts.filter((t) => t.status === "failed").length;
    const failedNotes = ts.filter((t) => t.status === "failed" && t.team?.role === "note").length;
    const standaloneFailed = Math.max(0, failedAll - Math.min(notesNeeds, failedNotes));
    const planReady = ts.filter((t) => isLead(t) && t.team?.phase === "plan_ready" && t.status !== "failed").length;
    return approvals + notesNeeds + outsideNeeds + standaloneFailed + planReady;
  })();
  const homeBadge = todayDecisions ?? fallbackBadge;
  const sessions = useSessions(ts, outside, agentTitles, nodes);
  const openTodaySessions = (filter: SessionFilter) => {
    sessions.setOrigin("manual");
    pushSessionPicker(filter);
  };
  const openNote = (noteId: string) => visit(`#/xiaoci?tab=wall&note=${encodeURIComponent(noteId)}`);
  const mood = readMood({
    approvals,
    notes: notesNeeds,
    outsideNeeds,
    plans: ts.filter((t) => t.team?.role === "lead" && t.team.phase === "plan_ready" && t.status !== "failed").length,
    failed: ts.filter((t) => t.status === "failed").length,
    running: ts.filter((t) => !t.automatic && (t.status === "running" || t.status === "queued") && t.team?.role !== "main").length
      + (outside ?? []).filter((o) => o.state === "working").length,
    needs: counts?.needs ?? 0,
    mentions: counts?.mention ?? 0, sourceErrors,
  }).mood;
  const openConversation = (c: Conversation) => { navigate("messages"); setJumpTo({ id: c.id, nonce: Date.now(), conv: c }); };

  const [more, setMore] = useState(false);
  const tabs = navigationTabs(counts, homeBadge, notesNeeds);
  const route = !hash.route ? preferences.start : session ? "session" : hash.route === "new" ? "new" : tabs.some((tab) => tab.key === hash.route) ? hash.route : "today";

  const settings = useWorkspaceSettings(route === "settings", !!pairing);
  const editor = route === "settings" ? suspended.current : undefined;
  const contentRoute = editor?.route ?? route;
  const tool = editor ? editor.tool : hash.params.get("tool");
  useEffect(() => { if (route !== "settings") suspended.current = undefined; }, [route]);
  const primary = ["today", "xiaoci", "messages"];
  const extra = tabs.filter(tab => !primary.includes(tab.key));
  const currentExtra = extra.find(tab => tab.key === route);
  const extraBadge = extra.reduce((sum, tab) => sum + tab.badge, 0);
  const newSession = () => { setSearch(null); setMore(false); visit("#/new"); };
  const showSearch = () => setSearch(route === "messages" ? "消息" : "最近");
  // These pages normally put their titles inside the scrolling content.
  const fixedTitle = pairing && (route === "today" && !deskPreview ? "今天"
    : route === "personal" ? currentExtra?.label : undefined);
  return (
    <PairingURL.Provider value={pairing}>
    <div className={`app${deskPreview ? " desk-v2" : ""}${peek ? " has-panel" : ""}`}
      onClick={event => {
        // Inline setup links (e.g. “怎么连接 AI？”) need the same return path as the sidebar.
        if (route === "settings" || event.defaultPrevented || event.button ||
            event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
        const link = event.target instanceof Element && event.target.closest<HTMLAnchorElement>('a[href^="#/settings?"]');
        if (!link || link.target) return;
        event.preventDefault();
        openSettings(link.hash);
      }}>
      {hubError && <div role="alert" className="hub-error">{hubError.includes("503") ? "暂时连不上工作台，正在重试" : hubError + "，数据可能不完整，正在重试"}</div>}
      <Sidebar groupSize={preferences.groupSize} active={route} onNavigate={navigate} onSearch={showSearch} mood={mood}
        sessions={sessions} onSessions={setSearch} onNewSession={newSession} peek={peek ?? session} onPeek={openRow}
        memoryBadge={counts?.memory_pending} devBadge={counts?.dev_pending} workflowBadge={counts?.workflow_waiting ?? 0} homeBadge={homeBadge} xiaociBadge={notesNeeds} messageBadge={counts?.needs ?? 0} approvalAlert={approvals > 0} />
      {route === "settings" && <main className="main">
        <SettingsPage pages={pages} value={preferences} onChange={setPreferences}
          params={hash.params} settings={settings} open={openSettings}/>
      </main>}
      {!session && contentRoute !== "settings" && <main className="main" hidden={!!editor}>
        {fixedTitle && <header className="desk-top"><h1>{fixedTitle}</h1><PairingLink/></header>}
        {contentRoute === "new" ? (
          <HandoffModal newSession key={tool} requestedTool={tool} onClose={closeDetail} onRun={() => {}} onCreated={t => {
            loadWork();
            const current = parseHash();
            if (current.route !== "new" || current.params.get("tool") !== hash.params.get("tool")) return;
            sessions.setOrigin("manual");
            history.replaceState(history.state, "", "#/session?id=" + encodeURIComponent(t.id));
            setHash(parseHash());
          }} />
        ) : route === "today" ? (
          <HomePage emptyNodes={emptyNodes} onPreview={openPreview} counts={counts} onCounts={onCounts} onOpenConversation={openConversation}
            tasks={taskFeed.tasks} tasksState={taskFeed.state} onRefreshTasks={loadWork}
            outside={outside ?? []} outsideState={outsideState} onRefreshOutside={refreshOutside}
            sessions={sessions} onSessions={openTodaySessions}
            onOpenTask={openFull} onOpenNote={openNote} onPeek={openRow} onNavigate={navigate}
            peek={peek} searchOpen={!!search} todayToken={todayToken}
            registerSaveBeforeLeave={(fn) => { saveTodayBeforeLeave.current = fn; }}
            onDecisionSync={onDecisionSync} />
        ) : contentRoute === "personal" ? (
          <PersonalPage showTitle={!fixedTitle} delegate={item => setHandoff({ personalID: item.id, instruction: item.title })}
            openChat={id => { setJumpTo({ id, nonce: Date.now() }); navigate("messages"); }}
            openTask={openFull} />
        ) : route === "xiaoci" ? (
          <AssistantPage resume={hash.params.get("topic") === "current"}
            initialTab={hash.params.get("tab")} targetNoteId={hash.params.get("note")}
            onPeek={openPreview} peek={peek}
            onCountsChanged={() => api.counts().then(setCounts).catch(() => {})} />
        ) : route === "messages" ? (
          <MessagesPage activity={{ items: workMessages(ts, outside ?? []), state: outsideFailed && taskFeed.state === "ok" ? "error" : taskFeed.state,
              onRefresh: loadWork, onOpen: id => {
                if (ts.some(t => t.id === id && t.team?.role === "main")) visit("#/xiaoci?topic=current");
                else openPreview(id);
              }, onCreate: newSession }}
            openChannels={hash.params.has("channels")} onCounts={onCounts} jumpTo={jumpTo} onJumped={() => setJumpTo(undefined)}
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
        <button className={`tabbar-item${session || route === "new" ? " is-active" : ""}`} onClick={browseSessions}>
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
    </PairingURL.Provider>
  );
}
