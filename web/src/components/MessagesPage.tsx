import { InboxTriage } from "./InboxTriage";
import { describeFailure, RecoveryBanner, useRecoveryFocus } from "../packages/controls";
import { Info, BellOff, AtSign, CircleDot, Hand, MessagesSquare, Siren, User, Users } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import type { LucideIcon } from "lucide-react";
import { api, ApiError, isMock, subscribe } from "../api";
import { InboxPriorities } from "./InboxPriorities";
import { Hedgehog } from "../hedgehog/Hedgehog";
import { ChannelGuide, FeishuLogin } from "./ChannelGuide";
import { ConversationList } from "./ConversationList";
import { PlatformMark, STATE_LABEL } from "../platform";
import { SourceStrip } from "./SourceStrip";
import { Thread } from "./Thread";
import { useFeishuDisplay } from "./FeishuContent";
import type { Conversation, Counts, Source, View } from "../types";

const TABS: Array<{ view: View; label: string; icon: LucideIcon; count?: boolean; tone?: string }> = [
  { view: "needs", label: "需要看", icon: Hand, count: true },
  { view: "fyi", label: "知悉", icon: Info, count: true },
  { view: "noise", label: "噪音", icon: BellOff, count: true },
  { view: "all", label: "全部", icon: MessagesSquare },
  { view: "unread", label: "未读", icon: CircleDot, count: true },
  { view: "mention", label: "@我", icon: AtSign, count: true },
  { view: "p2p", label: "私聊", icon: User },
  { view: "group", label: "群聊", icon: Users },
  { view: "alert", label: "线上告警", icon: Siren, count: true, tone: "alert" },
];

const EMPTY: Record<View, string> = {
  needs: "没有其他需要看的会话",
  fyi: "暂无只需知悉的消息",
  noise: "暂时没有噪音消息",
  all: "还没有同步到会话",
  unread: "全部已读",
  mention: "没有人 @ 你",
  p2p: "没有私聊",
  group: "没有群聊",
  alert: "没有线上告警，岁月静好",
};

const VIEWS: View[] = ["needs", "fyi", "noise", "all", "unread", "mention", "p2p", "group", "alert"];
const params = new URLSearchParams(location.search);
const initialView = (VIEWS as string[]).includes(params.get("v") ?? "") ? (params.get("v") as View) : "all";
const initialConv = params.get("c");

export function MessagesPage({ openChannels, onCounts, jumpTo, onJumped, agentReady = false, onHandoff }: {
  openChannels?: boolean;
  onCounts: (c: Counts) => void;
  /** From search (id only) or from the home page (the conversation itself). */
  jumpTo?: { id: string; nonce: number; conv?: Conversation };
  /** The jump is one-shot: clear it so a later visit to 消息 doesn't reopen it. */
  onJumped?: () => void;
  agentReady?: boolean;
  onHandoff?: (c: Conversation, instruction?: string) => void;
}) {
  const [view, setView] = useState<View>(initialView);
  const [filters, setFilters] = useState<string[]>([]);
  const [historyOnly, setHistoryOnly] = useState(false);
  const [starting, setStarting] = useState(false);
  const listSeq = useRef(0);
  const jumpSeq = useRef(0);
  const [more, setMore] = useState(false);
  const [listError, setListError] = useState<{ message: string; status?: number; kind: "initial" | "refresh" | "more" } | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const pages = useRef(1);
  const [sources, setSources] = useState<Source[]>([]);
  const [sourcesLoaded, setSourcesLoaded] = useState(false);
  const [sourceBusy, setSourceBusy] = useState(false);
  const [sourceError, setSourceError] = useState<{ message: string; status?: number } | null>(null);
  const [counts, setCounts] = useState<Counts | null>(null);
  const [workflowInbox, setWorkflowInbox] = useState<Record<string, number>>({});
  const inboxSeq = useRef(0);
  const [convs, setConvs] = useState<Conversation[]>([]);
  const convsRef = useRef<Conversation[]>([]);
  convsRef.current = convs;
  const [loading, setLoading] = useState(true);
  const [selected, setSelected] = useState<Conversation | null>(null);
  const { receipts } = useFeishuDisplay();
  const [receipt, setReceipt] = useState<{ at: number }>();
  const [version, setVersion] = useState(0);
  const [mock, setMock] = useState(isMock());
  const [notice, setNotice] = useState("");
  const [actionError, setActionError] = useState<{ subject: string; message: string; status?: number; retry?: () => void } | null>(null);
  const listPaneRef = useRef<HTMLDivElement>(null);
  const listErrRef = useRef<HTMLDivElement>(null);
  const sourceErrRef = useRef<HTMLDivElement>(null);
  const readMarkRef = useRef<{ id: string; at: string } | null>(null);
  useEffect(() => {
    if (!notice) return;
    const t = setTimeout(() => setNotice(""), 4000);
    return () => clearTimeout(t);
  }, [notice]);

  const sourceSeq = useRef(0);
  const loadSources = useCallback(() => {
    const id = ++sourceSeq.current;
    setSourceBusy(true);
    return api.sources(true)
      .then((items) => {
        if (id !== sourceSeq.current) return;
        setSources(items);
        setSourcesLoaded(true);
        setSourceError(null);
      })
      .catch((e) => {
        if (id !== sourceSeq.current) return;
        setSourceError({ message: (e as Error).message || "无法连接服务", status: e instanceof ApiError ? e.status : undefined });
      })
      .finally(() => {
        if (id === sourceSeq.current) setSourceBusy(false);
      });
  }, []);
  const loadCounts = useCallback(async () => {
    const id = ++inboxSeq.current;
    try {
      const next = await api.counts();
      if (id !== inboxSeq.current) return;
      setCounts(next); onCounts(next);
      const pending = next.workflow_waiting ? await api.workflowInbox() : {};
      if (id === inboxSeq.current) setWorkflowInbox(pending);
    } catch { /* retain the latest counts during reconnect */ }
  }, [onCounts]);
  const loadList = useCallback(async (targetPages = pages.current, mode: "initial" | "refresh" | "more" = "refresh") => {
    const seq = ++listSeq.current;
    const rows: Conversation[] = [];
    let hasMore = false;
    try {
      for (let page = 0; page < targetPages; page++) {
        const next = await api.conversations(view, filters, rows[rows.length - 1]);
        if (seq !== listSeq.current) return;
        rows.push(...next);
        hasMore = next.length === 50;
        if (next.length < 50) break;
      }
      if (seq !== listSeq.current) return;
      pages.current = targetPages;
      setMore(hasMore);
      setListError(null);
      setConvs([...new Map(rows.map((row) => [row.id, row])).values()]);
      setSelected((cur) => cur ? rows.find((c) => c.id === cur.id) ?? cur : cur);
    } catch (e) {
      if (seq === listSeq.current) {
        const kind = mode === "more" ? "more" : convsRef.current.length === 0 ? "initial" : "refresh";
        setListError({ message: (e as Error).message || "无法连接服务", status: e instanceof ApiError ? e.status : undefined, kind });
      }
    } finally {
      if (seq === listSeq.current) { setLoading(false); setLoadingMore(false); setMock(isMock()); }
    }
  }, [view, filters]);

  const restoreListFocus = useCallback(() => {
    const first = listPaneRef.current?.querySelector<HTMLElement>(".conv-row, .inbox-more");
    if (first) first.focus({ preventScroll: true });
    else document.querySelector<HTMLElement>(".page-head .tab.is-active")?.focus({ preventScroll: true });
  }, []);
  useRecoveryFocus(!!listError, listErrRef, restoreListFocus);
  useRecoveryFocus(!!sourceError, sourceErrRef, restoreListFocus);

  useEffect(() => {
    pages.current = 1;
    setListError(null);
    setConvs([]); setMore(false); setLoading(true); setLoadingMore(false);
    void loadList(1, "initial");
    return () => { listSeq.current++; };
  }, [loadList]);

  const filter = (ids: string[]) => {
    jumpSeq.current++;
    listSeq.current++;
    setListError(null);
    setFilters(ids);
    setHistoryOnly(false);
    setSelected((c) => c && ids.length && !ids.includes(c.source) ? null : c);
  };
  const showLogin = (id: string) => {
    filter([id]);
    setView("all");
    setSelected(null);
    void loadSources();
  };
  const startFeishu = async (id: string) => {
    setStarting(true);
    setActionError(null);
    try {
      await api.connectionAction(id, "start");
      await loadSources();
    } catch (e) {
      setActionError({
        subject: "启用飞书",
        message: (e as Error).message || "无法连接服务",
        status: e instanceof ApiError ? e.status : undefined,
        retry: () => void startFeishu(id),
      });
    } finally {
      setStarting(false);
    }
  };
  const single = filters.length === 1 ? sources.find((s) => s.id === filters[0]) : undefined;
  const loginSource = !selected && !historyOnly && single?.platform === "feishu" && single.can_login ? single : undefined;
  const connectionNotice = !selected && single?.id.startsWith("extension:") && single.platform === "feishu"
    && !single.counts?.all && !loginSource && single.state !== "ok" ? single : undefined;
  useEffect(() => {
    const refresh = () => { loadSources(); loadCounts(); };
    refresh();
    const timer = setInterval(() => { if (!document.hidden) refresh(); }, 15_000);
    return () => { clearInterval(timer); inboxSeq.current++; };
  }, [loadSources, loadCounts]);

  // Temporary bot reply permissions can expire even without new events.
  const activeID = selected?.id;
  const selectedSource = sources.find((s) => s.id === selected?.source);
  const transient = selected?.platform === "dingtalk" || selected?.source.startsWith("extension:");
  useEffect(() => {
    if (!activeID || !transient) return;
    let live = true;
    const timer = setInterval(() => {
      api.conversation(activeID).then((c) => {
        if (live) setSelected((old) => old?.id === activeID ? c : old);
      }).catch(() => {});
    }, 15_000);
    return () => { live = false; clearInterval(timer); };
  }, [activeID, transient]);

  // live refresh from SSE, debounced
  const refreshAll = useRef<() => void>(() => {});
  refreshAll.current = () => { loadSources(); loadCounts(); loadList(); setVersion((v) => v + 1); };
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const unsub = subscribe(() => {
      if (!timer) timer = setTimeout(() => { timer = undefined; refreshAll.current(); }, 80);
    });
    return () => { clearTimeout(timer); unsub(); };
  }, [mock]);

  // Fetch by ID so search, alert and deep links also work outside the first page.
  const linked = useRef(false);
  const jumpOpen = useCallback((id: string, conv?: Conversation, isJump = false) => {
    const seq = ++jumpSeq.current;
    setActionError(null);
    (conv ? Promise.resolve(conv) : api.conversation(id)).then((c) => {
      if (seq !== jumpSeq.current) return;
      setFilters([]);
      setView(c.is_alert ? "alert" : isJump ? (c.needs_attention ? "needs" : "all") : initialView);
      open(c);
    }).catch((e) => {
      if (seq === jumpSeq.current) {
        setActionError({
          subject: "打开目标会话",
          message: (e as Error).message || "无法连接服务",
          status: e instanceof ApiError ? e.status : undefined,
          retry: () => jumpOpen(id, undefined, isJump),
        });
      }
    });
  }, []);
  useEffect(() => {
    const id = jumpTo?.id ?? (!linked.current ? initialConv : null);
    linked.current = true;
    if (!id) return;
    if (jumpTo) onJumped?.();
    jumpOpen(id, jumpTo?.conv, !!jumpTo);
  }, [jumpTo?.nonce, jumpOpen]);

  const open = (c: Conversation, manual = false) => {
    jumpSeq.current++;
    setActionError(null);
    readMarkRef.current = null;
    setReceipt(manual && receipts && !isMock() && c.source === "extension:larkx:larkx"
      ? { at: Date.parse(c.last_message_at) } : undefined);
    setSelected(c);
  };

  const markRead = useCallback((c: Conversation, seenAt: string) => {
    if (c.unread <= 0 && c.mentions <= 0) return;
    if (readMarkRef.current?.id === c.id && readMarkRef.current?.at === seenAt) return;
    readMarkRef.current = { id: c.id, at: seenAt };
    api.read(c.id, seenAt).then(() => {
      setConvs((list) => list.map((x) => (x.id === c.id ? { ...x, unread: 0, mentions: 0 } : x)));
      setSelected((cur) => (cur && cur.id === c.id ? { ...cur, unread: 0, mentions: 0 } : cur));
      loadCounts(); loadSources();
    }).catch(() => {
      if (readMarkRef.current?.id === c.id && readMarkRef.current?.at === seenAt) readMarkRef.current = null;
    });
  }, [loadCounts, loadSources]);

  const done = (c: Conversation, seenAt?: string) => {
    setActionError(null);
    api.done(c.id, seenAt).then(() => {
      setSelected((cur) => (cur && cur.id === c.id ? { ...cur, needs_attention: false, tier: undefined, triage_mode: undefined, triage_reason: undefined } : cur));
      if (["needs", "fyi", "noise"].includes(view)) setConvs((list) => list.filter((x) => x.id !== c.id));
      loadCounts(); loadSources();
    }).catch((e) => {
      if (e instanceof ApiError && e.status === 409) {
        setNotice("处理期间有新消息，已保留会话");
        refreshAll.current();
      } else {
        setActionError({
          subject: "标记已处理",
          message: (e as Error).message || "无法连接服务",
          status: e instanceof ApiError ? e.status : undefined,
          retry: () => done(c, seenAt),
        });
      }
    });
  };

  return (
    <div className={`page${selected ? " has-detail" : ""}`}>
      <header className={`page-head${loginSource || connectionNotice ? " connection-head" : ""}`}>
        <div className="page-title-row">
          <h1>消息</h1>
          {mock && <span className="mock-tag" title="后端未连接，正在展示示例数据">示例数据</span>}
          <span className="page-title-actions">
            <InboxTriage />
            <ChannelGuide initiallyOpen={openChannels} sources={sources} refresh={loadSources} loginID={loginSource?.id} showLogin={showLogin} />
            <SourceStrip sources={sources} active={filters.length === 1 ? filters[0] : undefined} onPick={(id) => filter(id ? [id] : [])} />
          </span>
        </div>
        {sources.length > 0 && <div className="inbox-sources" role="group" aria-label="渠道筛选，可多选">
          <button aria-pressed={!filters.length} onClick={() => filter([])}>全部渠道</button>
          {sources.map((s) => {
            const active = filters.includes(s.id);
            const unread = s.counts?.unread ?? 0;
            return <button key={s.id} aria-pressed={active}
              title={`${s.name} · ${s.can_login ? "待登录" : STATE_LABEL[s.state]} · ${s.can_send ? "可发送" : "只读"} · ${unread} 个未读会话`}
              onClick={() => {
                if (!active && s.platform === "feishu" && s.can_login) showLogin(s.id);
                else filter(active ? filters.filter((id) => id !== s.id) : [...filters, s.id]);
              }}>
              <PlatformMark platform={s.platform} />{s.name}
              {(s.can_login || s.can_start) && <span className="source-signin">{s.can_start ? "已停用" : "待登录"}</span>}
              {unread > 0 && <b aria-label={`${unread} 个未读会话`}>{unread}</b>}
              {s.state === "error" && !s.can_login && <span className="source-fault" aria-label="连接异常">!</span>}
            </button>;
          })}
        </div>}
        {!loginSource && !connectionNotice && <div className="tabs" role="tablist">
          {TABS.map((t) => {
            const Icon = t.icon;
            const n = filters.length ? sources.reduce((sum, s) => sum + (filters.includes(s.id) ? s.counts?.[t.view] ?? 0 : 0), 0)
              : counts?.[t.view] ?? 0;
            return (
              <button key={t.view} role="tab" aria-selected={view === t.view}
                className={`tab${view === t.view ? " is-active" : ""}${t.tone === "alert" ? " tone-alert" : ""}`}
                onClick={() => { jumpSeq.current++; setView(t.view); }}>
                <Icon size={15} strokeWidth={1.9} />
                <span>{t.label}</span>
                {t.count && n > 0 ? <span className="tab-count">{n}</span> : null}
              </button>
            );
          })}
        </div>}
      </header>
      {notice && <div className="notice page-notice" role="status">{notice}</div>}
      {actionError && (
        <div className="page-recovery">
          <RecoveryBanner
            compact
            {...describeFailure({ error: actionError.message, status: actionError.status, kind: "action", subject: actionError.subject })}
            actionLabel={actionError.retry ? "重试" : undefined}
            onAction={actionError.retry}
            onDismiss={() => setActionError(null)}
          />
        </div>
      )}

      {loginSource ? (
        <FeishuLogin key={loginSource.id} source={loginSource} refresh={() => refreshAll.current()}
          showHistory={loginSource.counts?.all ? () => setHistoryOnly(true) : undefined} />
      ) : connectionNotice ? (
        <div className="thread-placeholder" role="status">
          <PlatformMark platform="feishu" size={32} />
          <strong>{connectionNotice.name}</strong>
          <span>{connectionNotice.state === "disabled" ? (connectionNotice.can_start ? "飞书已停用，无法扫码或接收新消息。启用后可重新连接。" : "此来源已停用。请在运行服务的电脑上打开「接入渠道」，查看已配置的飞书账号。")
            : connectionNotice.state === "error" ? connectionNotice.error || "飞书连接异常，请检查接入渠道"
            : connectionNotice.state === "syncing" ? "正在同步飞书消息…" : "正在连接飞书…"}</span>
          {connectionNotice.can_start && <button className="btn btn-primary" disabled={starting}
            onClick={() => void startFeishu(connectionNotice.id)}>{starting ? "正在启用…" : "启用飞书"}</button>}
        </div>
      ) : (
        <div className={`panes${selected ? " has-selection" : ""}`}>
          <div className="pane-list" ref={listPaneRef}>
            {sourceError && (
              <div className="list-recovery">
                <RecoveryBanner
                  containerRef={sourceErrRef}
                  compact
                  {...describeFailure({
                    error: sourceError.message,
                    status: sourceError.status,
                    kind: sources.length ? "refresh" : "initial",
                    subject: "渠道状态",
                    hasCached: sources.length > 0,
                  })}
                  busy={sourceBusy}
                  actionLabel="重试渠道"
                  onAction={() => void loadSources()}
                />
              </div>
            )}
            {listError && convs.length > 0 && listError.kind === "refresh" && (
              <div className="list-recovery">
                <RecoveryBanner
                  containerRef={listErrRef}
                  compact
                  {...describeFailure({
                    error: listError.message,
                    status: listError.status,
                    kind: "refresh",
                    subject: "会话列表",
                    hasCached: true,
                  })}
                  busy={loading}
                  actionLabel="重试刷新"
                  onAction={() => { setLoading(true); void loadList(pages.current, "refresh"); }}
                />
              </div>
            )}
            {(view === "needs" || view === "all") &&
              <InboxPriorities sources={sources} filters={filters} compact={view === "all"} version={version}
                onExpand={() => setView("needs")} onChat={id => {
                  const openPriorityChat = () => {
                    const token = ++jumpSeq.current;
                    setActionError(null);
                    api.conversation(id).then(chat => { if (token === jumpSeq.current) open(chat); })
                      .catch((e) => {
                        if (token === jumpSeq.current) {
                          setActionError({
                            subject: "打开重点会话",
                            message: (e as Error).message || "原文仍在事项中",
                            status: e instanceof ApiError ? e.status : undefined,
                            retry: openPriorityChat,
                          });
                        }
                      });
                  };
                  openPriorityChat();
                }} />}
            <ConversationList
              pending={workflowInbox}
              items={convs}
              selected={selected?.id}
              onSelect={c => open(c, true)}
              loading={loading}
              emptyText={EMPTY[view]}
              emptyMood={view === "needs" || view === "alert" || view === "unread" ? "happy" : "idle"}
              errorState={listError && convs.length === 0 ? (
                <RecoveryBanner
                  containerRef={listErrRef}
                  {...describeFailure({
                    error: listError.message,
                    status: listError.status,
                    kind: "initial",
                    subject: "会话列表",
                  })}
                  busy={loading}
                  actionLabel="重试加载"
                  onAction={() => { setLoading(true); void loadList(1, "initial"); }}
                />
              ) : undefined}
            />
            {listError && convs.length > 0 && listError.kind === "more" && (
              <div className="list-recovery">
                <RecoveryBanner
                  containerRef={listErrRef}
                  compact
                  {...describeFailure({
                    error: listError.message,
                    status: listError.status,
                    kind: "pagination",
                    subject: "更早会话",
                  })}
                  busy={loadingMore}
                  actionLabel="重试加载"
                  onAction={() => { setLoadingMore(true); void loadList(pages.current + 1, "more"); }}
                />
              </div>
            )}
            {more && (!listError || listError.kind !== "more") && <button className="btn btn-ghost inbox-more" disabled={loading || loadingMore} onClick={() => {
              setLoadingMore(true); void loadList(pages.current + 1, "more");
            }}>{loadingMore ? "加载中…" : "更早的会话"}</button>}
          </div>
          <div className="pane-thread">
            {selected ? (
              <>
                <button className="back-mobile" onClick={() => setSelected(null)}>← 返回</button>
                <Thread pending={workflowInbox[selected.id]} key={selected.id} conv={selected}
                  receipt={receipt} onNotice={setNotice}
                  source={selectedSource} sourceError={sourceError} sourceBusy={sourceBusy} sourcesLoaded={sourcesLoaded}
                  onRetrySources={() => void loadSources()}
                  onLoaded={seenAt => markRead(selected, seenAt)}
                  version={version} onDone={done} onSent={() => { void loadList(pages.current, "refresh"); loadCounts(); void loadSources(); }}
                  agentReady={agentReady} onHandoff={onHandoff} />
              </>
            ) : (
              <div className="thread-placeholder">
                <Hedgehog mood="idle" size={64} />
                <span>选一个会话，小刺陪你看</span>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
