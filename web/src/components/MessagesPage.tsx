import { InboxTriage } from "./InboxTriage";
import { pickReturnFocusId } from "../packages/composer/threadTarget";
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
  /** From search (id + optional messageId) or from the home page (the conversation itself). */
  jumpTo?: { id: string; nonce: number; conv?: Conversation; messageId?: string };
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
  const [listError, setListError] = useState(false);
  const pages = useRef(1);
  const [sources, setSources] = useState<Source[]>([]);
  const [counts, setCounts] = useState<Counts | null>(null);
  const [workflowInbox, setWorkflowInbox] = useState<Record<string, number>>({});
  const inboxSeq = useRef(0);
  const [convs, setConvs] = useState<Conversation[]>([]);
  const [loading, setLoading] = useState(true);
  const [selected, setSelected] = useState<Conversation | null>(null);
  const [targetMessage, setTargetMessage] = useState<{ convId: string; messageId: string; nonce: number }>();
  const [markingDone, setMarkingDone] = useState<string | null>(null);
  const markingDoneRef = useRef<string | null>(null);
  const lastSelectedId = useRef<string>();
  const returnFocusPending = useRef(false);
  const listPaneRef = useRef<HTMLDivElement>(null);
  const pageHeadRef = useRef<HTMLElement>(null);
  const backBtnRef = useRef<HTMLButtonElement>(null);
  const { receipts } = useFeishuDisplay();
  const [receipt, setReceipt] = useState<{ at: number }>();
  const [version, setVersion] = useState(0);
  const [mock, setMock] = useState(isMock());
  const [notice, setNotice] = useState("");
  useEffect(() => {
    if (!notice) return;
    const t = setTimeout(() => setNotice(""), 4000);
    return () => clearTimeout(t);
  }, [notice]);

  const sourceSeq = useRef(0);
  const loadSources = useCallback(() => {
    const id = ++sourceSeq.current;
    return api.sources(true).then((items) => { if (id === sourceSeq.current) setSources(items); }).catch(() => {});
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
  const loadList = useCallback(async () => {
    const seq = ++listSeq.current;
    const rows: Conversation[] = [];
    try {
      for (let page = 0; page < pages.current; page++) {
        const next = await api.conversations(view, filters, rows[rows.length - 1]);
        if (seq !== listSeq.current) return;
        rows.push(...next);
        setMore(next.length === 50);
        if (next.length < 50) break;
      }
      setListError(false);
      setConvs([...new Map(rows.map((row) => [row.id, row])).values()]);
      setSelected((cur) => cur ? rows.find((c) => c.id === cur.id) ?? cur : cur);
    } catch {
      if (seq === listSeq.current) setListError(true);
    } finally {
      if (seq === listSeq.current) { setLoading(false); setMock(isMock()); }
    }
  }, [view, filters]);

  useEffect(() => {
    pages.current = 1;
    setConvs([]); setMore(false); setLoading(true); loadList();
    return () => { listSeq.current++; };
  }, [loadList]);

  const filter = (ids: string[]) => {
    jumpSeq.current++;
    listSeq.current++;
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
    try {
      await api.connectionAction(id, "start");
      await loadSources();
    } catch (e) {
      setNotice(`启用飞书失败：${(e as Error).message}`);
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
  useEffect(() => {
    const id = jumpTo?.id ?? (!linked.current ? initialConv : null);
    const msgId = jumpTo?.messageId;
    const jumpNonce = jumpTo?.nonce ?? Date.now();
    linked.current = true;
    if (!id) return;
    if (jumpTo) onJumped?.();
    const seq = ++jumpSeq.current;
    (jumpTo?.conv ? Promise.resolve(jumpTo.conv) : api.conversation(id)).then((c) => {
      if (seq !== jumpSeq.current) return;
      setFilters([]);
      setView(c.is_alert ? "alert" : jumpTo ? (c.needs_attention ? "needs" : "all") : initialView);
      setTargetMessage(msgId ? { convId: c.id, messageId: msgId, nonce: jumpNonce } : undefined);
      open(c, false, !!msgId);
    }).catch(() => { if (seq === jumpSeq.current) setNotice("无法打开此会话"); });
  }, [jumpTo?.nonce]);

  useEffect(() => {
    if (selected || !returnFocusPending.current) return;
    returnFocusPending.current = false;
    const nextId = pickReturnFocusId(convs.map((c) => c.id), lastSelectedId.current);
    requestAnimationFrame(() => {
      const rows = listPaneRef.current?.querySelectorAll<HTMLButtonElement>(".conv-row");
      const match = nextId && rows ? Array.from(rows).find((el) => el.dataset.cid === nextId) : undefined;
      if (match) {
        match.focus();
        return;
      }
      const fallback = pageHeadRef.current?.querySelector<HTMLElement>(".tab.is-active, .inbox-sources button[aria-pressed='true']");
      fallback?.focus();
    });
  }, [selected, convs]);

  const open = (c: Conversation, manual = false, keepTarget = false) => {
    jumpSeq.current++;
    lastSelectedId.current = c.id;
    if (!keepTarget) setTargetMessage(undefined);
    setReceipt(manual && receipts && !isMock() && c.source === "extension:larkx:larkx"
      ? { at: Date.parse(c.last_message_at) } : undefined);
    setSelected(c);
    if (c.unread > 0 || c.mentions > 0) {
      api.read(c.id, c.last_message_at).then(() => {
        setConvs((list) => list.map((x) => (x.id === c.id ? { ...x, unread: 0, mentions: 0 } : x)));
        loadCounts(); loadSources();
      }).catch(() => {});
    }
  };

  const done = (c: Conversation, seenAt?: string): Promise<boolean> => {
    if (markingDoneRef.current === c.id) return Promise.resolve(false);
    markingDoneRef.current = c.id;
    setMarkingDone(c.id);
    return api.done(c.id, seenAt).then(() => {
      setSelected((cur) => (cur && cur.id === c.id ? { ...cur, needs_attention: false, tier: undefined, triage_mode: undefined, triage_reason: undefined } : cur));
      if (["needs", "fyi", "noise"].includes(view)) setConvs((list) => list.filter((x) => x.id !== c.id));
      loadCounts(); loadSources();
      return true;
    }).catch((e) => {
      if (e instanceof ApiError && e.status === 409) {
        setNotice("处理期间有新消息，已保留会话");
        refreshAll.current();
      } else {
        setNotice(`操作失败：${(e as Error).message}`);
      }
      return false;
    }).finally(() => {
      if (markingDoneRef.current === c.id) markingDoneRef.current = null;
      setMarkingDone((cur) => (cur === c.id ? null : cur));
    });
  };

  return (
    <div className={`page${selected ? " has-detail" : ""}`}>
      <header ref={pageHeadRef} className={`page-head${loginSource || connectionNotice ? " connection-head" : ""}`}>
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
            {(view === "needs" || view === "all") &&
              <InboxPriorities sources={sources} filters={filters} compact={view === "all"} version={version}
                onExpand={() => setView("needs")} onChat={id => {
                  const token = ++jumpSeq.current;
                  api.conversation(id).then(chat => { if (token === jumpSeq.current) open(chat); })
                    .catch(() => { if (token === jumpSeq.current) setNotice("无法打开会话，原文仍在事项中"); });
                }} />}
            <ConversationList pending={workflowInbox} items={convs} selected={selected?.id} onSelect={c => open(c, true)} loading={loading} emptyText={listError ? "会话加载失败" : EMPTY[view]}
              emptyMood={view === "needs" || view === "alert" || view === "unread" ? "happy" : "idle"} />
            {(more || listError) && <button type="button" className="btn btn-ghost inbox-more" aria-disabled={loading || undefined} onClick={() => {
              if (loading) return;
              if (!listError) pages.current++;
              setLoading(true); loadList();
            }}>{loading ? "加载中…" : listError ? "重新加载" : "更早的会话"}</button>}
          </div>
          <div className="pane-thread">
            {selected ? (
              <>
                <button ref={backBtnRef} type="button" className="back-mobile" onClick={() => {
                  returnFocusPending.current = true;
                  setSelected(null);
                }}>← 返回</button>
                <Thread pending={workflowInbox[selected.id]} key={selected.id} conv={selected}
                  receipt={receipt} onNotice={setNotice}
                  backRef={backBtnRef}
                  markingDone={markingDone === selected.id}
                  targetMessageId={targetMessage?.convId === selected.id ? targetMessage.messageId : undefined}
                  targetNonce={targetMessage?.convId === selected.id ? targetMessage.nonce : undefined}
                  onClearTarget={() => setTargetMessage(undefined)}
                  source={selectedSource} version={version} onDone={done} onSent={() => { loadList(); loadCounts(); loadSources(); }}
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
