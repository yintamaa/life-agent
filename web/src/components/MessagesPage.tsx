import { tr } from "@life-agent/language/locale";
import { DeskActions } from "../packages/desk";
import { phoneSettings } from "../packages/phone";
import { ActivityInbox, type ActivityProps } from "../packages/inbox/activity";
import { awaitingFirstMessage, ReceiverHelp, type Receiver } from "../packages/inbox/receiver";
import { isAndroidApp, isIOSApp } from "../lib/push";
import { InboxTriage } from "./InboxTriage";
import { InboxFilters, parseView } from "../packages/inbox";
import { useCallback, useEffect, useRef, useState } from "react";
import { api, ApiError, req, subscribe } from "../api";
import { InboxPriorities } from "./InboxPriorities";
import { Hedgehog } from "../hedgehog/Hedgehog";
import { ChannelGuide, FeishuLogin } from "./ChannelGuide";
import { ConversationList } from "./ConversationList";
import { PlatformMark, STATE_LABEL } from "../platform";
import { SourceStrip } from "./SourceStrip";
import { Thread } from "./Thread";
import { useFeishuDisplay } from "./FeishuContent";
import type { Conversation, Counts, Source, View } from "../types";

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

const params = new URLSearchParams(location.search);
const initialView = parseView(params.get("v"));
const initialConv = params.get("c");

export function MessagesPage({ activity, openChannels, onCounts, jumpTo, onJumped, agentReady = false, onHandoff }: {
  activity: ActivityProps;
  openChannels?: boolean;
  onCounts: (c: Counts) => void;
  /** From search (id only) or from the home page (the conversation itself). */
  jumpTo?: { id: string; nonce: number; conv?: Conversation };
  /** The jump is one-shot: clear it so a later visit to 消息 doesn't reopen it. */
  onJumped?: () => void;
  agentReady?: boolean;
  onHandoff?: (c: Conversation, instruction?: string) => void;
}) {
  const [mode, setMode] = useState<"auto" | "work" | "external">(() => {
    if (openChannels || initialConv || params.has("v") || jumpTo) return "external";
    const previous = history.state?.inboxMode;
    return previous === "work" || previous === "external" ? previous : "auto";
  });
  const [view, setView] = useState<View>(initialView);
  const [filters, setFilters] = useState<string[]>([]);
  const [historyOnly, setHistoryOnly] = useState(false);
  const [starting, setStarting] = useState(false);
  const listSeq = useRef(0);
  const jumpSeq = useRef(0);
  const [more, setMore] = useState(false);
  const [listError, setListError] = useState(false);
  const pages = useRef(1);
  const [sourceState, setSourceState] = useState<"loading" | "ready" | "error">("loading");
  const [sources, setSources] = useState<Source[]>([]);
  const [counts, setCounts] = useState<Counts | null>(null);
  const [workflowInbox, setWorkflowInbox] = useState<Record<string, number>>({});
  const inboxSeq = useRef(0);
  const [convs, setConvs] = useState<Conversation[]>([]);
  const [loading, setLoading] = useState(true);
  const [selected, setSelected] = useState<Conversation | null>(null);
  const { receipts } = useFeishuDisplay();
  const [receipt, setReceipt] = useState<{ at: number }>();
  const [version, setVersion] = useState(0);
  const [notice, setNotice] = useState("");
  useEffect(() => {
    if (!notice) return;
    const t = setTimeout(() => setNotice(""), 4000);
    return () => clearTimeout(t);
  }, [notice]);

  const sourceSeq = useRef(0);
  const loadSources = useCallback(() => {
    const id = ++sourceSeq.current;
    return api.sources(true).then(items => {
      if (id !== sourceSeq.current) return;
      setSources(items);
      setSourceState("ready");
      setFilters(prev => prev.some(key => !items.some(s => s.id === key))
        ? prev.filter(key => items.some(s => s.id === key)) : prev);
    }).catch(() => { if (id === sourceSeq.current) setSourceState("error"); });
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
      if (seq === listSeq.current) setLoading(false);
    }
  }, [view, filters]);

  useEffect(() => {
    pages.current = 1;
    setConvs([]); setMore(false); setLoading(true); loadList();
    return () => { listSeq.current++; };
  }, [loadList]);

  const filter = (ids: string[]) => {
    setMode("external");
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
      setNotice(tr("启用飞书失败：{0}", (e as Error).message));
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
    return () => { clearInterval(timer); inboxSeq.current++; sourceSeq.current++; };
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
    const restore = () => { if (!document.hidden) refreshAll.current(); };
    window.addEventListener("online", restore);
    document.addEventListener("visibilitychange", restore);
    const unsub = subscribe(() => {
      if (!timer) timer = setTimeout(() => { timer = undefined; refreshAll.current(); }, 80);
    });
    return () => {
      clearTimeout(timer); unsub();
      window.removeEventListener("online", restore);
      document.removeEventListener("visibilitychange", restore);
    };
  }, []);

  // Fetch by ID so search, alert and deep links also work outside the first page.
  const linked = useRef(false);
  useEffect(() => {
    const id = jumpTo?.id ?? (!linked.current ? initialConv : null);
    linked.current = true;
    if (!id) return;
    if (jumpTo) onJumped?.();
    const seq = ++jumpSeq.current;
    (jumpTo?.conv ? Promise.resolve(jumpTo.conv) : api.conversation(id)).then((c) => {
      if (seq !== jumpSeq.current) return;
      setFilters([]);
      setView(c.is_alert ? "alert" : jumpTo ? (c.needs_attention ? "needs" : "all") : initialView);
      open(c);
    }).catch(() => { if (seq === jumpSeq.current) setNotice(tr("无法打开此会话")); });
  }, [jumpTo?.nonce]);

  useEffect(() => {
    function restoreDetail() {
      if (!location.hash.startsWith("#/messages")) return;
      const id = history.state?.inboxDetail;
      const seq = ++jumpSeq.current;
      if (!id) { setSelected(null); return; }
      api.conversation(id).then(c => { if (seq === jumpSeq.current) open(c); })
        .catch(() => { if (seq === jumpSeq.current) setNotice(tr("无法恢复此会话，请从列表重试")); });
    }
    window.addEventListener("popstate", restoreDetail);
    return () => window.removeEventListener("popstate", restoreDetail);
  }, []);
  const open = (c: Conversation, manual = false) => {
    jumpSeq.current++;
    setMode("external");
    if (manual && matchMedia("(max-width: 760px), (pointer: coarse)").matches && !history.state?.inboxDetail) {
      history.replaceState({ ...history.state, inboxMode: "external" }, "");
      history.pushState({ ...history.state, inboxDetail: c.id }, "");
    }
    setReceipt(manual && receipts && c.source === "extension:larkx:larkx"
      ? { at: Date.parse(c.last_message_at) } : undefined);
    setSelected(c);
    if (c.unread > 0 || c.mentions > 0) {
      api.read(c.id, c.last_message_at).then(() => {
        // A newer arrival can land between opening a row and saving its read marker.
        setConvs(list => list.map(x => x.id === c.id && x.last_message_at === c.last_message_at
          ? { ...x, unread: 0, mentions: 0 } : x));
        loadCounts(); loadSources();
      }).catch(() => setNotice(tr("未能保存已读状态，重新打开会话可重试")));
    }
  };

  const done = (c: Conversation, seenAt?: string) => {
    api.done(c.id, seenAt).then(() => {
      setSelected((cur) => (cur && cur.id === c.id ? { ...cur, needs_attention: false, tier: undefined, triage_mode: undefined, triage_reason: undefined } : cur));
      if (["needs", "fyi", "noise"].includes(view)) setConvs((list) => list.filter((x) => x.id !== c.id));
      loadCounts(); loadSources();
    }).catch((e) => {
      if (e instanceof ApiError && e.status === 409) {
        setNotice(tr("处理期间有新消息，已保留会话"));
        refreshAll.current();
      } else {
        setNotice(tr("操作失败：{0}", (e as Error).message));
      }
    });
  };

  const noSources = !sources.length && !selected && !convs.length;
  const waiting = !selected && !convs.length && view === "all" && awaitingFirstMessage(sources, filters);
  const empty = (noSources || waiting) && !listError && !loading && sourceState === "ready";
  const checking = noSources && !listError && (loading || sourceState === "loading");
  const work = mode === "work" || (mode === "auto" && (empty || (noSources && (sourceState === "error" || listError))));
  useEffect(() => {
    if (mode === "auto" && !loading && sourceState !== "loading") setMode(work ? "work" : "external");
  }, [mode, loading, work, sourceState]);
  const [receiver, setReceiver] = useState<Receiver | null>();
  const [check, recheck] = useState(0);
  useEffect(() => {
    if (work || !empty) return;
    let live = true;
    setReceiver(undefined);
    req<Receiver>("/api/device/info").then(info => {
      if (live) setReceiver(typeof info.ingest === "boolean" ? info : null);
    }).catch(() => { if (live) setReceiver(null); });
    return () => { live = false; };
  }, [empty, work, check]);
  const switchMode = (target: "work" | "external") => {
    jumpSeq.current++;
    if (history.state?.inboxDetail) history.back();
    else history.replaceState({ ...history.state, inboxMode: target }, "");
    setSelected(null); setMode(target);
  };
  const retry = () => {
    recheck(n => n + 1);
    setSourceState("loading");
    setLoading(true);
    refreshAll.current();
  };
  return (
    <div className={`page messages-page${selected ? " has-detail" : ""}`}>
      <header className={`page-head${loginSource || connectionNotice || !sources.length ? " connection-head" : ""}`}>
        <div className="page-title-row">
          <h1>{tr("消息")}</h1>
          <div className="page-title-actions">
            {!work && sources.length > 0 && <InboxTriage hasFeishu={sources.some(s => s.id === "extension:larkx:larkx" && s.state !== "disabled")} />}
            <ChannelGuide sourceState={sourceState} initiallyOpen={openChannels} sources={sources} refresh={loadSources} loginID={loginSource?.id} showLogin={showLogin} />
            {!work && sources.length > 0 && <SourceStrip sources={sources} active={filters.length === 1 ? filters[0] : undefined} onPick={(id) => filter(id ? [id] : [])} />}
          </div>
          <DeskActions/>
        </div>
        <div className="inbox-tabs" role="group" aria-label={tr("消息分类")}>
          <button type="button" aria-pressed={work} onClick={() => switchMode("work")}>{tr("工作台")}</button>
          <button type="button" aria-pressed={!work} onClick={() => switchMode("external")}>{tr("外部消息")}{counts?.unread ? " · " + counts.unread : ""}</button>
        </div>
        {!work && (sources.length > 1 || filters.length > 0) && <div className="inbox-sources" role="group" aria-label={tr("渠道筛选，可多选")}>
          <button aria-pressed={!filters.length} onClick={() => filter([])}>{tr("全部渠道")}</button>
          {sources.map((s) => {
            const active = filters.includes(s.id);
            const unread = s.counts?.unread ?? 0;
            return <button key={s.id} aria-pressed={active}
              title={tr("{0} · {1} · {2} · {3} 个未读会话", s.name, s.can_login ? tr("待登录") : STATE_LABEL[s.state], s.can_send ? tr("已开启发送，实际投递未验证") : tr("只读"), unread)}
              onClick={() => {
                if (!active && s.platform === "feishu" && s.can_login) showLogin(s.id);
                else filter(active ? filters.filter((id) => id !== s.id) : [...filters, s.id]);
              }}>
              <PlatformMark platform={s.platform} />{s.name}
              {(s.can_login || s.can_start) && <span className="source-signin">{s.can_start ? tr("已停用") : tr("待登录")}</span>}
              {unread > 0 && <b aria-label={tr("{0} 个未读会话", unread)}>{unread}</b>}
              {s.state === "error" && !s.can_login && <span className="source-fault" aria-label={tr("连接异常")}>!</span>}
            </button>;
          })}
        </div>}
        {!work && sources.length > 0 && !loginSource && !connectionNotice && <InboxFilters
          value={view} counts={counts} sources={sources} selected={filters}
          onChange={next => { jumpSeq.current++; setView(next); }} />}
      </header>
      {sourceState === "error" && <div className="notice page-notice" role="alert">
        {tr("渠道状态加载失败，消息列表可能不完整。")}<button className="btn btn-ghost" onClick={retry}>{tr("重试")}</button>
      </div>}
      {notice && <div className="notice page-notice" role="status">{notice}</div>}

      {work ? <ActivityInbox {...activity} /> : checking ? (
        <div className="thread-placeholder" role="status">{tr("正在检查消息来源…")}</div>
      ) : empty ? (
        <section className="thread-placeholder inbox-empty" role="status">
          <Hedgehog mood="idle" size={60} />
          <strong>{waiting ? tr("等待手机首次上传") : tr("尚未连接外部消息来源")}</strong>
          {!waiting && <span>{tr("在「渠道管理」查看电脑上配置的账号。连接成功后，外部会话会出现在这里。")}</span>}
          <ReceiverHelp info={receiver} platform={isAndroidApp() ? "android" : isIOSApp() ? "ios" : "web"}
            phone={phoneSettings()}
            settings="#/settings?section=receiver" retry={() => recheck(n => n + 1)}/>
          <button className="btn btn-primary" onClick={() => switchMode("work")}>{tr("查看工作台消息")}</button>
          <button className="btn btn-ghost" onClick={retry}>{tr("重新检查")}</button>
        </section>
      ) : noSources && sourceState === "error" && !listError ? null : loginSource ? (
        <FeishuLogin key={loginSource.id} source={loginSource} refresh={() => refreshAll.current()}
          showHistory={loginSource.counts?.all ? () => setHistoryOnly(true) : undefined} />
      ) : connectionNotice ? (
        <div className="thread-placeholder" role="status">
          <PlatformMark platform="feishu" size={32} />
          <strong>{connectionNotice.name}</strong>
          <span>{connectionNotice.state === "disabled" ? (connectionNotice.can_start ? tr("飞书已停用，无法扫码或接收新消息。启用后可重新连接。") : tr("此来源已停用。请在运行服务的电脑上打开「渠道管理」，查看已配置的飞书账号。"))
            : connectionNotice.state === "error" ? connectionNotice.error || tr("飞书连接异常，请检查渠道管理")
            : connectionNotice.state === "syncing" ? tr("正在同步飞书消息…") : tr("正在连接飞书…")}</span>
          {connectionNotice.can_start && <button className="btn btn-primary" disabled={starting}
            onClick={() => void startFeishu(connectionNotice.id)}>{starting ? tr("正在启用…") : tr("启用飞书")}</button>}
        </div>
      ) : (
        <div className={`panes${selected ? " has-selection" : ""}`}>
          <div className="pane-list">
            {(view === "needs" || view === "all") &&
              <InboxPriorities sources={sources} filters={filters} compact={view === "all"} version={version}
                onExpand={() => setView("needs")} onChat={id => {
                  const token = ++jumpSeq.current;
                  api.conversation(id).then(chat => { if (token === jumpSeq.current) open(chat); })
                    .catch(() => { if (token === jumpSeq.current) setNotice(tr("无法打开会话，原文仍在事项中")); });
                }} />}
            <ConversationList pending={workflowInbox} items={convs} selected={selected?.id} onSelect={c => open(c, true)} loading={loading} emptyText={listError ? tr("会话加载失败") : tr(EMPTY[view])}
              emptyMood={view === "needs" || view === "alert" || view === "unread" ? "happy" : "idle"} />
            {(more || listError) && <button className="btn btn-ghost inbox-more" disabled={loading} onClick={() => {
              if (!listError) pages.current++;
              setLoading(true); loadList();
            }}>{loading ? tr("加载中…") : listError ? tr("重新加载") : tr("更早的会话")}</button>}
          </div>
          <div className="pane-thread">
            {selected ? (
              <>
                <button className="back-mobile" onClick={() => history.state?.inboxDetail ? history.back() : setSelected(null)}>{tr("← 返回")}</button>
                <Thread pending={workflowInbox[selected.id]} key={selected.id} conv={selected}
                  receipt={receipt} onNotice={setNotice}
                  source={selectedSource} version={version} onDone={done} onSent={() => { loadList(); loadCounts(); loadSources(); }}
                  agentReady={agentReady} onHandoff={onHandoff} />
              </>
            ) : (
              <div className="thread-placeholder">
                <Hedgehog mood="idle" size={64} />
                <span>{tr("选一个会话，小刺陪你看")}</span>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
