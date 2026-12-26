import { Workspace, WorkspaceSwitch } from "./packages/workspaces";
import { ConnectionNotice, DeskActions, PairingURL } from "./packages/desk";
import { LanguageNotice, useLanguage, tr } from "@life-agent/language";
import { isAndroidApp, isIOSApp } from "./lib/push";
import { workMessages } from "./lib/workMessages";
import { pairedPhone, phoneWorkspaces, phoneSettings, syncPhoneAppearance, syncPhoneConnection } from "./packages/phone";
import { fitKeyboard } from "./packages/phone/keyboard";
import { PhoneActions } from "./components/PhoneActions";
import { useDraftWarning } from "./lib/useSessionDraft";
import { useNewDrafts } from "./lib/useTaskDraft";
import { inspectAgent } from "./packages/onboarding/checks";
import { readPreferences } from "./packages/preferences";
import { classifyWindows } from "./packages/origin";
import { WorkdayReminder } from "./components/InboxPriorities";
import { prepareDraft } from "./packages/priority";
import { SettingsPage, useWorkspaceSettings } from "./components/SettingsPage";
import { ActionDialog } from "./packages/controls";
import { ChartColumn, MessagesSquare, Grid2X2, Plus, X, Settings, BookOpen, GitPullRequest, Bot, ListTodo, MessageSquareText, Search, Sparkles, Sun } from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { api, ApiError, req, subscribe } from "./api";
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
import { SearchModal, type SearchMode } from "./components/SearchModal";
import { Sidebar } from "./components/Sidebar";
import { UsagePanel } from "./packages/usage";
import { needsPlanReview, RUNTIME_LABEL } from "./lib/task";
import { Hedgehog } from "./hedgehog/Hedgehog";
import { readMood } from "./hedgehog/mood";
import { useSessions } from "./components/useSessions";
import type { Conversation, Counts, NodeStatus, OutsideSession, Source, Task, Template } from "./types";
import { reportHubRead, useSessionSync, useStatusRead } from "./lib/sessionSync";

function navigationTabs(counts: Counts | null, homeBadge = 0, notesNeeds = 0) {
  return [
    { key: "today", label: tr("今天"), icon: Sun, badge: homeBadge },
    { key: "xiaoci", label: tr("小刺"), icon: Sparkles, badge: notesNeeds, alert: notesNeeds > 0 },
    { key: "personal", label: tr("待办"), icon: ListTodo, badge: 0 },
    { key: "messages", label: tr("消息"), icon: MessageSquareText, badge: counts?.needs ?? 0 },
    { key: "agents", label: "Agent", icon: Bot, badge: counts?.workflow_waiting ?? 0, alert: true },
    { key: "memory", label: tr("记忆"), icon: BookOpen, badge: 0 },
    { key: "dev", label: tr("研发"), icon: GitPullRequest, badge: counts?.dev_pending ?? 0 },
    { key: "settings", label: tr("设置"), icon: Settings, badge: 0 },
  ];
}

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
  const blocked = isAndroidApp() || isIOSApp() || pairedPhone() || window.top !== window;
  const native = phoneWorkspaces();
  const [identity, setIdentity] = useState<{ name: string; scope?: string }>();
  const [available, setAvailable] = useState<boolean | undefined>(blocked ? false : undefined);
  useEffect(() => {
    if (window.top !== window || (blocked && !native)) return;
    let active = true;
    let retry: ReturnType<typeof setTimeout>;
    const check = () => req<{ pairing?: boolean; workspace?: string; workspaceScope?: string }>("/api/device/info").then(info => {
      if (!active) return;
      setAvailable(!blocked && info.pairing === true);
      setIdentity({
        name: typeof info.workspace === "string" ? info.workspace.trim() : "",
        scope: !blocked && info.pairing === true ? info.workspaceScope : undefined,
      });
    }).catch(() => { if (active) retry = setTimeout(check, 10000); });
    void check();
    return () => { active = false; clearTimeout(retry); };
  }, [blocked, native]);
  const workspace = window.top !== window || (blocked && !native) ? undefined : {
    native, name: identity?.name || (!native && identity && !available ? location.host : tr("工作台")), scope: identity?.scope,
  };
  return { workspace, href: !blocked && available ? "#/settings?section=pairing" : undefined, checking: !blocked && available === undefined };
}

export default function App() {
  const { workspace, href: pairing, checking: checkingPairing } = useLocalPairing();
  const { language } = useLanguage();
  useLayoutEffect(() => {
    document.documentElement.lang = language;
    document.title = language === "en" ? "Moki" : "小刺 Moki";
  }, [language]);
  useEffect(syncPhoneAppearance, []);
  useEffect(fitKeyboard, []);
  const [latestDraft] = useNewDrafts();
  const newRoute = latestDraft?.href ?? "#/new";
  const draftWarning = useDraftWarning();
  const [more, setMore] = useState(() => !!history.state?.morePages);
  const afterDismiss = useRef<() => void>();
  const openMore = () => {
    history.pushState({ ...history.state, morePages: true }, "");
    setMore(true);
  };
  const closeMore = (then?: () => void) => {
    if (history.state?.morePages) {
      afterDismiss.current = then;
      history.back();
    } else {
      setMore(false);
      then?.();
    }
  };
  const pages = navigationTabs(null).filter(tab => tab.key !== "settings");
  const [preferences, setPreferences] = useState(() => readPreferences(pages));
  const [hash, setHash] = useState(parseHash);
  const restorePicker = (): SearchMode | "用量" | null => history.state?.workbenchTab === "usage" ? "用量" : history.state?.sessionPicker
    ? history.state.sessionActivity ? "动态" : "最近" : null;
  const [search, setSearch] = useState(restorePicker);
  const switchSearch = (mode: SearchMode) => {
    if (history.state?.sessionPicker) {
      history.replaceState({ ...history.state, sessionActivity: mode === "动态" }, "");
    }
    setSearch(mode);
  };
  // Android WebView delegates system Back to browser history. Give the
  // full-screen picker its own entry without replacing the underlying route.
  // Keep only the latest return position in memory. Don't persist search terms in URLs or history.
  const [returnTo, setReturnTo] = useState<{ key: number; position: PickerPosition }>();
  // Both tabs share one Back step. Keep the underlying editor mounted.
  const tabPage = search && history.state?.workbenchTab;
  const openTab = (tab: "usage" | "sessions") => {
    if (tabPage === tab) return;
    const usage = tab === "usage";
    const state = { ...history.state, workbenchTab: tab,
      sessionPicker: usage ? undefined : Date.now(), sessionActivity: false };
    if (tabPage) history.replaceState(state, "");
    else history.pushState(state, "");
    setSearch(usage ? "用量" : "最近");
  };
  const leaveTab = (next: () => void) => {
    if (!tabPage) return next();
    afterDismiss.current = next;
    history.back();
  };
  const closeSearch = () => {
    if (history.state?.sessionPicker || history.state?.workbenchTab) history.back();
    else setSearch(null);
  };
  useEffect(() => {
    const restore = () => {
      setSearch(restorePicker());
      setMore(!!history.state?.morePages);
      const then = afterDismiss.current;
      afterDismiss.current = undefined;
      then?.();
    };
    window.addEventListener("popstate", restore);
    return () => window.removeEventListener("popstate", restore);
  }, []);
  const [hubError, setHubError] = useState<number | "offline">();
  const [nativeRecovery, setNativeRecovery] = useState(false);
  const unreachable = hubError === "offline" || hubError === 503;
  useEffect(() => { setNativeRecovery(syncPhoneConnection(unreachable)); }, [unreachable]);
  const [checkingHub, setCheckingHub] = useState(false);
  const retryHub = useRef<() => void>();
  const [counts, setCounts] = useState<Counts | null>(null);
  const [jumpTo, setJumpTo] = useState<{ id: string; nonce: number; conv?: Conversation }>();
  // conv set = "交给 Agent" from a conversation; conv undefined = standalone 新建任务
  const [handoff, setHandoff] = useState<{ personalID?: string; conv?: Conversation; template?: Template; instruction?: string } | null>(null);
  const [emptyNodes, setEmptyNodes] = useState(false);
  const [nodes, setNodes] = useState<NodeStatus[]>([]);
  const agentReady = inspectAgent(nodes).state === "ready";
  const [sourceErrors, setSourceErrors] = useState<string[]>([]);
  const session = hash.route === "session" ? hash.params.get("id") : null;
  const matchedEvent = Number(hash.params.get("event"));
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
  const refreshOutside = useCallback(async (signal?: AbortSignal) => {
    const seq = ++outsideSeq.current;
    // A hung listing must time out before the next 10s poll supersedes it.
    const controller = new AbortController();
    const abort = () => controller.abort();
    const deadline = setTimeout(abort, 8000);
    signal?.addEventListener("abort", abort, { once:true });
    try {
      const list = await api.outside(controller.signal);
      if (seq === outsideSeq.current) { setOutside(list); setOutsideFailed(false); }
    } catch { if (seq === outsideSeq.current && !signal?.aborted) setOutsideFailed(true); }
    finally {
      clearTimeout(deadline);
      signal?.removeEventListener("abort", abort);
    }
  }, []);
  const loadWork = useStatusRead(async signal => {
    const outside = refreshOutside(signal);
    try {
      const [manual, automatic] = await Promise.all([api.tasks("active", "manual", signal), api.tasks("active", "automatic", signal)]);
      if (signal.aborted) return;
      // The two recent feeds are capped. An older approval must remain actionable.
      const tasks = new Map([...manual, ...automatic].map(t => [t.id, t]));
      if (manual.length >= 100 || automatic.length >= 100) {
        for (const item of await api.tasks("active", "approvals", signal)) tasks.set(item.id, item);
      }
      if (!signal.aborted) setTaskFeed({ tasks: [...tasks.values()], state: "ok" });
    } catch (e) {
      // A timed-out task feed must release the initial loading gate for
      // outside sessions. Discard unmount cancellations as before.
      if (!signal.aborted || signal.reason?.name === "TimeoutError") {
        setTaskFeed(f => ({ tasks: f.tasks, state: e instanceof ApiError && e.status === 503 ? "off" : "error" }));
      }
    }
    await outside;
  });

  // Keep sidebar badges fresh on every page (one shared SSE connection).
  useEffect(() => {
    // Bound the existing read, including on a Wi-Fi to VPN handoff. Recheck
    // in place: reloading the document would drop drafts and attachments.
    let active: AbortController | undefined;
    let retry: ReturnType<typeof setTimeout> | undefined;
    const load = async (force = false) => {
      if (active && !force) return;
      clearTimeout(retry);
      active?.abort();
      const controller = active = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 6000);
      if (force) setCheckingHub(true);
      try {
        const next = await api.counts(controller.signal);
        if (active !== controller) return;
        setCounts(next);
        setHubError(undefined);
        const recovered = reportHubRead(true);
        if (recovered || force) {
          loadNodes(); loadSources(); loadWork();
        }
      } catch (error) {
        if (active !== controller) return;
        reportHubRead(false);
        setHubError(error instanceof ApiError ? error.status : "offline");
        retry = setTimeout(() => void load(), 5000);
      } finally {
        clearTimeout(timeout);
        if (active === controller) {
          active = undefined;
          setCheckingHub(false);
        }
      }
    };
    const loadNodes = () => api.nodes().then(list => {
      setNodes(list); setEmptyNodes(inspectAgent(list).state !== "ready");
    }).catch(() => { setNodes([]); setEmptyNodes(false); });
    const loadSources = () => api.sources()
      .then((ss: Source[]) => setSourceErrors(ss.filter((x) => x.state === "error").map((x) => x.name)))
      .catch(() => {});
    const recheck = retryHub.current = () => void load(true);
    window.addEventListener("online", recheck);
    window.addEventListener("offline", recheck);
    load(); loadNodes(); loadSources(); loadWork();
    window.addEventListener("lifeagent:tools", loadNodes);
    api.agents().then((as) => setAgentTitles(Object.fromEntries(as.map((a) => [a.name, a.title || a.name])))).catch(() => {});
    let timer: ReturnType<typeof setTimeout> | undefined;
    const unsub = subscribe(() => {
      if (!timer) timer = setTimeout(() => { timer = undefined; load(); loadWork(); }, 600);
    });
    const t = setInterval(() => { load(); loadNodes(); loadSources(); loadWork(); }, preferences.refreshSeconds * 1000);
    // Outside sessions change state without a page being told (a lost event or reconnect).
    const o = setInterval(() => { if (document.visibilityState === "visible") void refreshOutside(); }, 10_000);
    return () => {
      window.removeEventListener("lifeagent:tools", loadNodes);
      window.removeEventListener("online", recheck);
      window.removeEventListener("offline", recheck);
      retryHub.current = undefined;
      active?.abort(); active = undefined;
      clearTimeout(retry); clearTimeout(timer); unsub(); clearInterval(t); clearInterval(o);
    };
  }, [loadWork, refreshOutside, preferences.refreshSeconds]);

  useEffect(() => {
    const onHash = () => setHash(parseHash());
    window.addEventListener("hashchange", onHash);
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        if (handoff || document.querySelector('.new-session[aria-busy="true"]')) return;
        if (history.state?.sessionPicker || history.state?.workbenchTab) return history.back();
        setSearch(o => o ? null : (parseHash().route || preferences.start) === "messages" ? "消息" : "最近");
      }
    };
    window.addEventListener("keydown", onKey);
    return () => { window.removeEventListener("hashchange", onHash); window.removeEventListener("keydown", onKey); };
  }, [preferences.start, handoff]);

  // A detour through Settings should not discard unsent local editors.
  const suspended = useRef<{ route: string; tool: string | null }>();
  // Keep the current thread at its reading position during the detour.
  // Do not put drafts, scroll positions or pairing data in the URL.
  const pairingOrigin = useRef<{
    hash: string; top: number; header: boolean; session: string | null; peek: string | null; matchedEvent: number;
  }>();
  const openSettings = (target: string, replace = false) => {
    if (target === location.hash) return;
    if (replace) {
      history.replaceState(history.state, "", target);
      setHash(parseHash());
      return;
    }
    if (target === pairing) {
      pairingOrigin.current = {
        hash: location.hash, session, peek, matchedEvent,
        top: document.querySelector(".settings-page")?.scrollTop ?? 0,
        header: !!document.activeElement?.closest(".desk-pair"),
      };
    }
    if (route === "personal" || (route === "new" && !document.querySelector('.new-session[aria-busy="true"]'))) {
      suspended.current = { route, tool: hash.params.get("tool") };
    }
    // A mobile picker already pushed a temporary entry for the Back gesture.
    if (history.state?.modelMenu) history.replaceState({ settingsFrom: location.hash }, "", target);
    else history.pushState({ settingsFrom: location.hash }, "", target);
    setHash(parseHash());
  };
  const navigate = (k: string) => {
    if (k === "new") return visit(newRoute);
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
    history.pushState({ sessionFrom: location.hash }, "", target);
    setHash(parseHash());
  };
  const openFull = (id: string) => visit(`#/session?id=${encodeURIComponent(id)}`);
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
    params.set("agent", id);
    visit(`#/${route}?${params}`);
  };
  // Rows in the rail and on Today mix independent sessions and delegated work.
  const openRow = (id: string) => {
    if (id === peek) return closeDetail();
    const task = taskFeed.tasks.find(t => t.id === id);
    if (task?.parent_id || task?.team?.role === "note" || task?.team?.role === "sub" ||
        (!task && sessions.allEntries.some(row => row.id === id && row.parentId))) openPreview(id);
    else openFull(id);
  };
  const onCounts = useCallback((c: Counts) => setCounts(c), []);
  const approvals = counts?.approvals ?? 0;
  const notesNeeds = (counts?.notes_needs ?? 0) + (counts?.assistant_questions ?? 0);
  const plans = taskFeed.tasks.filter(needsPlanReview).length;
  const homeBadge = approvals + notesNeeds + plans;
  // The rail's hedgehog mirrors the home page; task details (failed / running) are home-only.
  const ts = taskFeed.tasks;
  // An external window can be the mirror of a running workbench task.
  // A successful window scan alone cannot establish who owns that turn.
  const retryListing = taskFeed.state === "error" || taskFeed.state === "off"
    ? loadWork : outsideFailed ? refreshOutside : undefined;
  useSessionSync(ts, outside);
  const windows = useMemo(() => classifyWindows(ts, outside ?? []), [ts, outside]);
  const sessions = useSessions(ts, windows, agentTitles, nodes, { value: preferences, onChange: setPreferences });
  const mood = readMood({
    approvals,
    notes: notesNeeds,
    plans,
    failed: ts.filter((t) => t.status === "failed" && !t.parent_id).length,
    running: sessions.manual.filter(row => row.state === "working" || row.state === "queued").length,
    needs: counts?.needs ?? 0,
    mentions: counts?.mention ?? 0, sourceErrors,
  }).mood;
  const openConversation = (c: Conversation) => { navigate("messages"); setJumpTo({ id: c.id, nonce: Date.now(), conv: c }); };

  const tabs = navigationTabs(counts, homeBadge, notesNeeds);
  const route = !hash.route ? preferences.start : session ? "session" : hash.route === "new" ? "new" : tabs.some((tab) => tab.key === hash.route) ? hash.route : "today";

  const pairingDetail = route === "settings" && hash.params.get("section") === "pairing";
  const held = pairingDetail && !peek ? pairingOrigin.current : undefined;
  const fullSession = held?.session ?? session;
  const focusEvent = held?.matchedEvent ?? matchedEvent;
  useLayoutEffect(() => {
    const origin = pairingOrigin.current;
    if (pairingDetail || !origin) return;
    pairingOrigin.current = undefined;
    if (origin.hash !== location.hash) return;
    const pane = document.querySelector<HTMLElement>(".settings-page");
    if (pane) pane.scrollTop = origin.top;
    const source = origin.header
      ? document.querySelector<HTMLElement>(origin.peek ? ".agent-panel .desk-pair" : ".main:not([hidden]) .desk-pair")
      : pane?.querySelector<HTMLElement>(`a[href="${pairing}"]`);
    source?.focus({ preventScroll:true });
  }, [pairingDetail, pairing]);
  const settings = useWorkspaceSettings(route === "settings", !!pairing);
  const editor = route === "settings" ? suspended.current : undefined;
  const contentRoute = editor?.route ?? route;
  const tool = editor ? editor.tool : hash.params.get("tool");
  useEffect(() => { if (route !== "settings") suspended.current = undefined; }, [route]);
  const primary = ["today", "xiaoci", "messages"];
  const extra = tabs.filter(tab => !primary.includes(tab.key));
  const currentExtra = extra.find(tab => tab.key === route);
  const extraBadge = extra.reduce((sum, tab) => sum + tab.badge, 0);
  const openDraft = (href = newRoute) => {
    if (location.hash === href && history.state?.sessionPicker) return closeSearch();
    setSearch(null);
    visit(href);
  };
  const newSession = () => openDraft();
  const showSearch = () => setSearch(route === "messages" ? "消息" : "最近");
  const activeTab = tabPage || (session || route === "new" ? "sessions" : currentExtra ? "more" : route);
  const fixedTitle = route === "personal" ? currentExtra?.label : undefined;
  return (
    <Workspace.Provider value={workspace}>
    <PairingURL.Provider value={pairing}>
    {hubError && !(unreachable && nativeRecovery) && <ConnectionNotice message={unreachable ? tr("暂时连不上工作台") :
      tr("工作台数据读取失败（HTTP {0}）", hubError)}
      settings={phoneSettings()} checking={checkingHub} retry={() => retryHub.current?.()}/>}
    <div data-tab-page={tabPage || undefined} className={peek ? "app has-panel" : "app"}
      onClick={event => {
        // Keep the source tab for inline replies and setup links. A pasted
        // session URL still has no in-app origin and uses the safe fallback.
        if (event.defaultPrevented || event.button ||
            event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
        const link = event.target instanceof Element && event.target.closest<HTMLAnchorElement>('a[href^="#/settings?"],a[href^="#/session?"]');
        if (!link || link.target || link.hasAttribute("download")) return;
        if (link.hash.startsWith("#/session?")) {
          event.preventDefault();
          visit(link.hash);
          return;
        }
        if (route === "settings" && link.hash !== pairing) return;
        event.preventDefault();
        openSettings(link.hash);
      }}>
      <LanguageNotice/>
      {draftWarning && <div className="draft-warning" role="status">{tr("本机存储不可用，刷新前请复制草稿。")}</div>}
      <Sidebar active={route} onNavigate={navigate} onSearch={showSearch} mood={mood}
        sessions={sessions} onSessions={setSearch} onNewSession={newSession} peek={peek ?? session} onPeek={openRow}
        devBadge={counts?.dev_pending} workflowBadge={counts?.workflow_waiting ?? 0} homeBadge={homeBadge} xiaociBadge={notesNeeds} messageBadge={counts?.needs ?? 0} approvalAlert={approvals > 0} />
      {route === "settings" && <main className="main">
        <SettingsPage pages={pages} value={preferences} onChange={setPreferences}
          params={hash.params} settings={settings} checkingPairing={checkingPairing} open={openSettings}/>
      </main>}
      {!session && contentRoute !== "settings" && <main className="main" hidden={!!editor}>
        {(route === "messages" || route === "xiaoci" || route === "agents" || route === "memory" || route === "dev") &&
          <WorkdayReminder open={() => navigate("today")}/>}
        {fixedTitle && <header className="desk-top"><h1>{fixedTitle}</h1><DeskActions/></header>}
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
          <HomePage emptyNodes={emptyNodes} peek={peek} onPreview={openPreview} counts={counts} onCounts={onCounts} onOpenConversation={openConversation}
            tasks={taskFeed.tasks} tasksState={taskFeed.state} onRefreshTasks={loadWork} sessions={sessions} onSessions={setSearch}
            onPeek={openRow} onNavigate={navigate} />
        ) : contentRoute === "personal" ? (
          <PersonalPage showTitle={!fixedTitle} target={hash.params.get("item")} delegate={item => setHandoff({ personalID: item.id,
            instruction: item.capture || item.conversation || item.advice ? prepareDraft(item.title, item.advice) : item.title })}
            openChat={id => { setJumpTo({ id, nonce: Date.now() }); navigate("messages"); }}
            openTask={openFull} />
        ) : route === "xiaoci" ? (
          <AssistantPage resume={hash.params.get("topic") === "current"} initialTopic={hash.params.get("from")} initialQuestion={hash.params.get("question")} onPeek={openPreview} peek={peek}
            onCountsChanged={() => api.counts().then(setCounts).catch(() => {})} />
        ) : route === "messages" ? (
          <MessagesPage openChannels={hash.params.has("channels")} onCounts={onCounts} jumpTo={jumpTo} onJumped={() => setJumpTo(undefined)}
            agentReady={agentReady} onHandoff={(conv, instruction) => setHandoff({ conv, instruction })} />
        ) : route === "memory" ? (
          <MemoryPage key={hash.params.toString()} params={hash.params}/>
        ) : route === "dev" ? (
          <DeveloperPage onPeek={openPreview} />
        ) : route === "agents" ? (
          <AgentsPage templateID={hash.params.get("template")} conversation={hash.params.get("conversation")} onOpenConversation={openConversation} tasks={ts} onPeek={openPreview} section={hash.params.get("tab")} runID={hash.params.get("run")}
            onLaunch={(template) => setHandoff({ template })} />
        ) : null}
      </main>}
      {/* Stable keys keep the same stream, scroll position and composer on expand/back. */}
      {[fullSession, held?.peek ?? peek].map(id => id && (
        <AgentPanel key={id} summary={ts.find(t => t.id === id)} full={id === fullSession} hidden={!!held} taskId={id} displayTitle={sessions.alias(id)}
          refreshOutside={refreshOutside} retryListing={retryListing}
          focusSeq={id === fullSession && Number.isSafeInteger(focusEvent) && focusEvent > 0 ? focusEvent : undefined}
          onClose={closeDetail} onOpen={openPreview} onOpenFull={openFull} agentTitles={agentTitles}
          hubUnavailable={unreachable}
          outside={taskFeed.state === "loading" || !outside ? null : windows} />
      ))}
      <nav className="tabbar" aria-label={tr("主导航")}>
        {tabs.filter(tab => primary.includes(tab.key)).map(({ key, label, icon: Icon, badge, alert }) => (
          <button key={key} className={`tabbar-item${activeTab === key ? " is-active" : ""}`} aria-current={activeTab === key ? "page" : undefined}
            onClick={() => leaveTab(() => navigate(key))}>
            <span className="tabbar-icon">
              <Icon size={20} strokeWidth={1.8} />
              {badge ? <span className={`tabbar-badge${alert ? " is-alert" : ""}`}>{badge > 99 ? "99+" : badge}</span> : null}
            </span>
            <span>{label}</span>
          </button>
        ))}
        <button className={`tabbar-item${activeTab === "sessions" ? " is-active" : ""}`} aria-current={activeTab === "sessions" ? "page" : undefined} onClick={() => openTab("sessions")}>
          <span className="tabbar-icon"><MessagesSquare size={20} strokeWidth={1.8} /></span>
          <span>{tr("会话")}</span>
        </button>
        <button className={`tabbar-item${activeTab === "usage" ? " is-active" : ""}`} aria-label={tr("用量统计")}
          aria-current={activeTab === "usage" ? "page" : undefined} onClick={() => openTab("usage")}>
          <span className="tabbar-icon"><ChartColumn size={20} strokeWidth={1.8}/></span>
          <span>{tr("用量")}</span>
        </button>
        <button className={`tabbar-item${activeTab === "more" ? " is-active" : ""}`} aria-label={tr("更多页面")} aria-haspopup="dialog" aria-expanded={more} onClick={openMore}>
          <span className="tabbar-icon"><Grid2X2 size={20}/>{!!extraBadge && <span className="tabbar-badge">{extraBadge}</span>}</span>
          <span>{tr("更多")}</span>
        </button>
      </nav>
      {more && <ActionDialog title={tr("更多页面")} className="more-pages" busy={false} onDismiss={() => closeMore()}>
        <header><strong><Hedgehog mood={mood} size={32} animate={false}/><span className="ws-fallback">{tr("小刺 Moki")}</span><WorkspaceSwitch place="more"/></strong><button aria-label={tr("关闭")} onClick={() => closeMore()}><X size={18}/></button></header>
        <nav>{extra.map(({ key, icon: Icon, label, badge }) =>
          <button key={key} aria-current={route === key ? "page" : undefined} onClick={() => closeMore(() => leaveTab(() => navigate(key)))}>
            <Icon size={19}/>{label}{!!badge && <span className="nav-badge">{badge}</span>}
          </button>)}
          <button onClick={() => closeMore(() => leaveTab(() => setSearch("消息")))}><Search size={19}/>{tr("搜索消息")}</button>
        </nav>
        <PhoneActions approvals={approvals} onReload={() => closeMore()}/>
        <button className="rail-create" onClick={() => closeMore(() => leaveTab(newSession))}><Plus size={18}/>{latestDraft ? tr("继续草稿") : tr("新建会话")}</button>
      </ActionDialog>}
      {search === "用量" ? <main className="usage-dialog tab-page">
        <UsagePanel load={api.usage} quota={api.quota} names={RUNTIME_LABEL} onClose={closeSearch}/>
      </main> : search && <SearchModal inline={!!tabPage}
        position={returnTo && returnTo.key === history.state?.sessionPicker ? returnTo.position : undefined}
        remember={position => {
          if (position.dialogue && !history.state?.sessionPicker) {
            history.pushState({ ...history.state, sessionPicker: Date.now() }, "");
          }
          if (history.state?.sessionPicker) setReturnTo({ key: history.state.sessionPicker, position });
        }}
        openMatch={(id, seq) => {
          if (id === session && seq === matchedEvent && !peek) return closeSearch();
          setSearch(null);
          visit(`#/session?id=${encodeURIComponent(id)}&event=${seq}`);
        }}
        onNew={openDraft} mode={search} setMode={switchSearch} sessions={sessions} selected={peek ?? session}
        activity={{ items: search === "动态" ? workMessages(ts, windows) : [],
          state: outsideFailed && taskFeed.state === "ok" ? "error" : taskFeed.state,
          onRefresh: loadWork, onCreate: newSession, onOpen: id => {
            if (history.state?.sessionPicker && (id === peek || (id === session && !peek))) return closeSearch();
            setSearch(null);
            if (ts.some(t => t.id === id && t.team?.role === "main")) visit("#/xiaoci?topic=current");
            else openPreview(id);
          } }}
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
    </Workspace.Provider>
  );
}
