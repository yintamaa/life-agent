import { createReplyDrafts, type Outgoing, type UncertainSend } from "../packages/composer/replyDraft";
import { evaluateSendGate, resolveMessageTarget } from "../packages/composer/threadTarget";
import { sendOnEnter } from "../packages/composer";
import { collect } from "./PersonalPage";
import { Gallery, AttachmentPicker } from "./ChatMedia";
import "./ChatTools.css";
import { TriageHint } from "./InboxTriage";
import { Contribute } from "./Knowledge";
import { FeishuBody, feishuPreview, FeishuSettings, useFeishuDisplay } from "./FeishuContent";
import { EmojiPicker, FeishuReactions, useEmotions, type Emotions } from "./FeishuReactions";
import { inlineEmotions } from "../lib/feishuEmoji";
import { MessageRules } from "./MessageRules";
import { ListPlus, ArrowDown, Workflow, Bot, Check, Copy, ExternalLink, FileText, Image as ImageIcon, Link2, Mic, Reply, SendHorizontal, Video, X } from "lucide-react";
import { Fragment, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type RefObject } from "react";
import { api, ApiError, isMock, newOpKey } from "../api";
import { PLATFORM } from "../platform";
import { clockTime, dayLabel, sameDay } from "../lib/time";
import type { Conversation, Message, Source } from "../types";

const replyDraft = createReplyDrafts<Message>();

const byTime = (a: Message, b: Message) => Date.parse(a.sent_at) - Date.parse(b.sent_at);

const TYPE_ICON: Partial<Record<Message["type"], typeof FileText>> = {
  image: ImageIcon, file: FileText, voice: Mic, video: Video, link: Link2,
};

export function Thread({ conv, source, pending = 0, version, onDone, onSent, agentReady = false, onHandoff, receipt, onNotice, backRef, markingDone = false, targetMessageId, targetNonce, onClearTarget }: {
  receipt?: { at: number };
  onNotice: (text: string) => void;
  conv: Conversation;
  source?: Source;
  pending?: number;
  version: number;
  onDone: (c: Conversation, seenAt?: string) => Promise<boolean> | void;
  onSent: () => void;
  agentReady?: boolean;
  onHandoff?: (c: Conversation, instruction?: string) => void;
  backRef?: RefObject<HTMLButtonElement>;
  markingDone?: boolean;
  targetMessageId?: string;
  targetNonce?: number;
  onClearTarget?: () => void;
}) {
  const [rulesOpen, setRulesOpen] = useState(false);
  const destination = JSON.stringify([isMock(), conv.source, conv.id]);
  const store = useMemo(() => replyDraft(destination), [destination]);
  const { quote, text, busy, error, outgoing, uncertain } = useSyncExternalStore(store.subscribe, store.snapshot, store.snapshot);
  const [confirmed, setConfirmed] = useState<Message>();
  const [attaching, setAttaching] = useState(false);
  const sending = busy || attaching;
  const selectQuote = (message?: Message) => {
    store.edit(text, message);
    setConfirmed(message);
  };
  const { setOutgoing } = store;
  const prefs = useFeishuDisplay();
  const larkx = conv.source === "extension:larkx:larkx";
  const disconnected = source?.state === "disabled";
  const extension = conv.source.startsWith("extension:");
  const manual = !disconnected && !!source?.manual_send;
  const [check, setCheck] = useState<{ fingerprint?: string; can_reply?: boolean; can_react?: boolean; can_attach?: boolean; emoji_keys?: string[]; error?: string }>({});
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    setCheck({});
    if (!manual) return;
    let active = true;
    api.prepareSend(conv.id).then(
      result => { if (active) setCheck(result); },
      error => { if (active) setCheck({ error: error.message || "暂时无法检查飞书发送权限" }); },
    );
    return () => { active = false; };
  }, [manual, conv.id, attempt]);
  const canSend = manual ? !!check.fingerprint :
    !disconnected && conv.can_send && (extension || conv.platform === "feishu" ? source?.can_send !== false : true);
  const canReply = !extension || (larkx && manual && !!check.can_reply);
  const blocked = disconnected ? "仅历史消息，重新连接来源后可加载媒体"
    : manual ? check.error : source?.can_login ? "请先扫码登录飞书" : source?.send_blocked;
  const interactive = ["feishu", "extension", "qq", "discord", "telegram", "slack"].includes(conv.platform);
  const [{ msgs, more: localMore }, setHistory] = useState<{ msgs: Message[]; more: boolean }>({ msgs: [], more: false });
  const online = larkx && (source?.state === "ok" || source?.state === "syncing");
  const emotions = useEmotions(conv.id, msgs[msgs.length - 1]?.id, online);
  const [cursor, setCursor] = useState<number>();
  const remote = online && cursor !== 0;
  const more = localMore || remote;
  const fetching = useRef(false);
  const started = useRef(false);
  const [loading, setLoading] = useState(true);
  const [reloading, setReloading] = useState(false);
  const [err, setErr] = useState("");
  const loadSeq = useRef(0);
  const reloadBtn = useRef<HTMLButtonElement>(null);
  const composerInputRef = useRef<HTMLTextAreaElement>(null);
  const headRef = useRef<HTMLElement>(null);
  const handoffBtnRef = useRef<HTMLButtonElement>(null);
  const rulesBtnRef = useRef<HTMLButtonElement>(null);
  const [doneFeedback, setDoneFeedback] = useState("");
  useEffect(() => {
    if (!doneFeedback) return;
    const t = setTimeout(() => setDoneFeedback(""), 4000);
    return () => clearTimeout(t);
  }, [doneFeedback]);
  const scroller = useRef<HTMLDivElement>(null);
  // MessagesPage keys this component by conversation ID.
  const [paging, setPaging] = useState(false);
  const [pageError, setPageError] = useState("");
  const [refresh, setRefresh] = useState(0);
  const [pendingNew, setPendingNew] = useState(false);
  const [away, setAway] = useState(false);
  const [entry] = useState(() => ({ count: conv.unread, at: Date.parse(conv.last_message_at) }));
  const [unreadID, setUnreadID] = useState("");
  const [activeTarget, setActiveTarget] = useState<{ id: string; nonce: number } | undefined>(() =>
    targetMessageId ? { id: targetMessageId, nonce: targetNonce ?? 0 } : undefined);
  const [highlightedId, setHighlightedId] = useState("");
  useEffect(() => {
    if (!targetMessageId) return;
    setActiveTarget({ id: targetMessageId, nonce: targetNonce ?? 0 });
  }, [targetMessageId, targetNonce]);
  const pinned = useRef(true);
  const jumpTo = useCallback((id: string) => {
    const row = Array.from(scroller.current?.querySelectorAll<HTMLElement>("[data-mid]") ?? []).find(el => el.dataset.mid === id);
    if (!row) return false;
    pinned.current = false;
    setHighlightedId(id);
    row.scrollIntoView({ block: "center" });
    if (!window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      row.querySelector(".bubble")?.animate?.([{ backgroundColor: "var(--accent-soft)", boxShadow: "0 0 0 2px var(--accent)" }, {}], 1200);
    }
    return true;
  }, []);
  useEffect(() => {
    if (!entry.count || unreadID || !msgs.length) return;
    const before = msgs.filter(m => !m.is_self && m.type !== "system" && Date.parse(m.sent_at) <= entry.at);
    if (before.length >= entry.count) setUnreadID(before[before.length - entry.count].id);
  }, [msgs, entry, unreadID]);
  const anchor = useRef<{ row: Element; top: number }>();
  const scrollToEnd = () => {
    const el = scroller.current;
    if (el) el.scrollTop = el.scrollHeight;
    pinned.current = true;
    setAway(false);
    setPendingNew(false);
  };
  const showOutgoing = (item: Outgoing) => {
    if (!item.error && !item.receipt) scrollToEnd();
    setOutgoing(prev => [...prev.filter(x => x.key !== item.key), item]);
  };
  const dismiss = (key: string) => setOutgoing(prev => prev.filter(x => x.key !== key));
  useEffect(() => {
    if (outgoing.some(x => x.receipt && msgs.some(m => m.id === x.receipt))) {
      setOutgoing(prev => prev.filter(x => !x.receipt || !msgs.some(m => m.id === x.receipt)));
    }
  }, [msgs, outgoing, setOutgoing]);
  const mergePage = (rows: Message[], hasLocal: boolean, initial: boolean) => {
    const el = scroller.current;
    if (el && (!initial || !pinned.current)) {
      const top = el.getBoundingClientRect().top;
      const row = Array.from(el.querySelectorAll(".msg, .msg-system")).find(r => r.getBoundingClientRect().bottom > top);
      if (row) anchor.current = { row, top: row.getBoundingClientRect().top };
    }
    setHistory(prev => {
      const merged = new Map(prev.msgs.map(m => [m.id, m]));
      for (const m of rows) {
        if (!merged.has(m.id) || m.type === "card" || m.text.startsWith("[日程")) merged.set(m.id, m);
      }
      return { msgs: [...merged.values()].sort(byTime), more: hasLocal };
    });
  };

  const earlier = async (initial = false) => {
    if (fetching.current || !more) return;
    fetching.current = true;
    started.current = true;
    setPaging(true); setPageError("");
    const first = msgs[0]?.id;
    try {
      let hasLocal = localMore;
      let cached: Message[] = [];
      if (!initial && first && localMore) {
        cached = await api.messages(conv.id, first);
        hasLocal = cached.length === 50;
        mergePage(cached, hasLocal, false);
      }
      if (remote) {
        const known = new Set(msgs.map(m => m.id));
        const rows: Message[] = [];
        let next = cursor;
        try {
          // The first page repairs gaps. Only skip overlapping windows if
          // there was no local page to show in response to this scroll.
          for (let i = 0; i < 3; i++) {
            const page = await api.history(conv.id, next);
            next = page.before;
            rows.push(...page.messages);
            if (initial || cached.length || !next || page.messages.some(m => !known.has(m.id))) break;
          }
        } catch (e) {
          if (e instanceof ApiError && [403, 501].includes(e.status)) next = 0;
          else setPageError((e as Error).message);
        }
        setCursor(next);
        if (rows.length) mergePage(rows, hasLocal, initial);
        if (!initial && rows.length && first) void emotions.load(first);
        if (initial && rows.some(m => !known.has(m.id))) void emotions.load();
      }
    } catch (e) { setPageError((e as Error).message); }
    finally { fetching.current = false; setPaging(false); }
  };

  useEffect(() => {
    if (!loading && online && !err && !started.current) void earlier(true);
  }, [loading, online, err]);

  const nearTop = (el: HTMLDivElement) => {
    if (el.scrollTop < 80 && !pageError && !paging && !loading && more) void earlier();
  };

  const loadMessages = useCallback(async (explicit = false) => {
    const seq = ++loadSeq.current;
    if (explicit) setReloading(true);
    try {
      const rows = await api.messages(conv.id);
      if (seq !== loadSeq.current) return;
      setErr("");
      setHistory((prev) => {
        const fresh = { msgs: rows, more: rows.length === 50 };
        if (!prev.msgs.length) return fresh;
        // Retain older pages unless a full page arrived while offline.
        const merged = new Map(prev.msgs.map((m) => [m.id, m]));
        if (fresh.more && !rows.some((m) => merged.has(m.id))) return fresh;
        for (const row of rows) merged.set(row.id, row);
        const mergedMsgs = Array.from(merged.values()).sort(byTime);
        return { msgs: mergedMsgs, more: prev.more };
      });
      if (explicit) {
        const hadReloadFocus = reloadBtn.current && document.activeElement === reloadBtn.current;
        requestAnimationFrame(() => {
          if (hadReloadFocus || document.activeElement === document.body) {
            composerInputRef.current?.focus();
          }
        });
      }
    } catch (e) {
      if (seq === loadSeq.current) setErr(String((e as Error)?.message ?? e));
    } finally {
      if (seq === loadSeq.current) {
        setLoading(false);
        setReloading(false);
      }
    }
  }, [conv.id]);

  useEffect(() => {
    void loadMessages(false);
    return () => { loadSeq.current++; };
  }, [loadMessages, version, refresh]);

  const handled = useRef<typeof receipt>();
  useEffect(() => {
    if (!receipt || handled.current === receipt) return;
    if (!prefs.receipts || !larkx || err || document.hidden) {
      handled.current = receipt;
      return;
    }
    if (loading || !source || (manual && !check.fingerprint && !check.error)) return;
    handled.current = receipt;
    if (!manual || !check.fingerprint || !online) {
      onNotice("当前飞书连接无法同步已读");
      return;
    }
    const target = [...msgs].reverse().find(m => !m.is_self && m.type !== "system" && Date.parse(m.sent_at) <= receipt.at);
    if (target) api.readReceipt(conv.id, target.id, check.fingerprint).catch(() => onNotice("飞书已读同步未确认，请在飞书核对"));
  }, [receipt, prefs.receipts, larkx, err, loading, source, manual, check, online, msgs, conv.id, onNotice]);

  const lastID = useRef("");
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const latest = msgs[msgs.length - 1]?.id ?? "";
    const mark = anchor.current;
    anchor.current = undefined;
    if (mark && el.contains(mark.row)) {
      el.scrollTop += mark.row.getBoundingClientRect().top - mark.top;
      pinned.current = false;
    } else if (pinned.current) {
      el.scrollTop = el.scrollHeight;
    } else if (latest !== lastID.current) {
      setPendingNew(true);
    }
    lastID.current = latest;
  }, [msgs, prefs, emotions.values, outgoing.length]);

  const byID = useMemo(() => new Map(msgs.map((m) => [m.id, m])), [msgs]);
  const loadedIds = useMemo(() => new Set(msgs.map((m) => m.id)), [msgs]);
  const targetState = resolveMessageTarget(activeTarget?.id, loadedIds, { loading, error: !!err, hasMore: more, paging });
  useEffect(() => {
    if (!activeTarget || targetState !== "found") return;
    if (jumpTo(activeTarget.id)) {
      setActiveTarget(undefined);
      onClearTarget?.();
    }
  }, [activeTarget, targetState, jumpTo, onClearTarget]);
  const initialBlocked = !msgs.length && (loading || !!err);
  const baseline = `${msgs.length}:${msgs[msgs.length - 1]?.id ?? ""}`;
  const original = quote && byID.get(quote.id);
  const quoteReady = !loading && !err && original && original.type !== "system" && original.conversation_id === conv.id && original.sender_id === quote?.sender_id;
  const canLoadQuote = !loading && !err && !original && more;
  const review = quote && (confirmed !== quote || !quoteReady)
    ? loading ? "正在核对引用…" : err ? "无法核对引用" : canLoadQuote ? pageError || "原消息不在已加载的记录中" : !quoteReady ? "未找到原消息" : "继续引用这条消息？"
    : undefined;
  const isGroup = conv.kind === "group";
  const p = PLATFORM[conv.platform];

  return (
    <section className="thread" aria-label={conv.title}>
      <header className="thread-head" ref={headRef} tabIndex={-1}>
        <div className="thread-title">
          <span className="thread-name">{conv.title}</span>
          <span className="thread-meta">
            <span className="thread-chip" style={{ color: p.color }}>{p.label}</span>
            {conv.platform === "notification" ? "通知摘要 · 只读" : conv.kind === "group" ? "群聊" : conv.kind === "p2p" ? "私聊" : "邮件"}
            {conv.platform !== "notification" && conv.source.includes(":") ? ` · ${conv.source.split(":")[1]}` : ""}
          </span>
        </div>
        <div className="thread-actions">
          {larkx && <FeishuSettings />}
          {onHandoff && <button ref={rulesBtnRef} type="button" className="btn btn-ghost" title="消息规则" aria-label="消息规则" onClick={() => setRulesOpen(true)}>
            <Workflow size={14} /><span className="btn-label">消息规则</span>
          </button>}
          {onHandoff && (
            <button ref={handoffBtnRef} type="button" className="btn btn-ghost btn-agent" onClick={() => onHandoff(conv)} disabled={!agentReady}
              title={agentReady ? "带着这个会话的上下文，把事情交给 Agent" : "没有在线的 Agent 节点（config.yaml 里配置 node）"}>
              <Bot size={14} /> <span className="btn-label">交给 Agent</span>
            </button>
          )}
          {(conv.needs_attention || conv.tier) && (
            <button type="button" className="btn btn-ghost" aria-disabled={markingDone || undefined}
              onClick={async (e) => {
                if (markingDone) return;
                const hadFocus = document.activeElement === e.currentTarget;
                const ok = await onDone(conv, msgs.length ? msgs[msgs.length - 1].sent_at : conv.last_message_at);
                if (ok) {
                  setDoneFeedback("已标记为已处理");
                  if (hadFocus || document.activeElement === document.body) {
                    requestAnimationFrame(() => {
                      const back = backRef?.current;
                      if (back && back.getClientRects().length) back.focus();
                      else if (handoffBtnRef.current && !handoffBtnRef.current.disabled) handoffBtnRef.current.focus();
                      else if (rulesBtnRef.current) rulesBtnRef.current.focus();
                      else headRef.current?.focus();
                    });
                  }
                }
              }} title="从分拣列表移除">
              <Check size={14} /> {markingDone ? "处理中…" : "标记已处理"}
            </button>
          )}
        </div>
      </header>

      <TriageHint conv={conv} />
      {doneFeedback && <div className="im-quote thread-done-status" role="status"><Check size={14} />{doneFeedback}</div>}
      {pending > 0 && <a className="thread-review" href={`#/agents?tab=runs&conversation=${encodeURIComponent(conv.id)}`}>
        <Workflow size={14} />此会话有 {pending} 项工作流待确认<span>查看记录 →</span>
      </a>}
      <div className="thread-body" ref={scroller}
        onWheel={e => { if (e.deltaY < 0) nearTop(e.currentTarget); }}
        onScroll={(e) => {
        const el = e.currentTarget;
        pinned.current = el.scrollHeight - el.scrollTop - el.clientHeight < 48;
        setAway(!pinned.current);
        if (pinned.current) setPendingNew(false);
        if (!pinned.current) nearTop(el);
      }}>
        {!loading && err && msgs.length > 0 && <div className="thread-reload-bar">
          <span role="alert">刷新失败，当前显示上次消息：{err}</span>
          <button ref={reloadBtn} type="button" className="btn btn-ghost btn-sm" aria-disabled={reloading || undefined}
            onClick={() => { if (!reloading) void loadMessages(true); }}>
            {reloading ? "重新加载中…" : "重新加载"}
          </button>
        </div>}
        {(targetState === "load_more" || targetState === "missing") && <div className="thread-locate-bar" role="status">
          <span>{targetState === "load_more" ? "命中消息在更早记录中" : "未在当前记录中找到命中消息"}</span>
          {targetState === "load_more" && <button type="button" className="btn btn-ghost btn-sm" aria-disabled={paging || undefined}
            onClick={() => { if (!paging) void earlier(); }}>
            {paging ? "正在加载…" : "加载更早消息并定位"}
          </button>}
          <button type="button" className="btn btn-quiet btn-sm" onClick={() => { setActiveTarget(undefined); onClearTarget?.(); }}>
            {targetState === "load_more" ? "忽略" : "知道了"}
          </button>
        </div>}
        {!loading && more && <div className="thread-history">
          <button type="button" className="btn btn-ghost btn-sm" aria-disabled={paging || undefined} onClick={() => { if (!paging) void earlier(); }}>{paging ? "正在加载历史消息…" : pageError ? "重试" : "加载更早消息"}</button>
          {pageError && <span className="composer-err" role="alert">{pageError}</span>}
        </div>}
        {loading && !msgs.length && <div className="thread-empty" role="status">加载中…</div>}
        {!loading && err && !msgs.length && <div className="thread-empty error">
          <span role="alert">加载失败：{err}</span>
          <div className="thread-empty-actions">
            <button ref={reloadBtn} type="button" className="btn btn-ghost" aria-disabled={reloading || undefined}
              onClick={() => { if (!reloading) void loadMessages(true); }}>
              {reloading ? "重新加载中…" : "重新加载"}
            </button>
          </div>
        </div>}
        {!loading && !err && !paging && msgs.length === 0 && <div className="thread-empty">暂无消息</div>}
        {msgs.map((original, i) => {
          const extra = emotions.values[original.id];
          const m = extra?.inline ? { ...original, text: inlineEmotions(original.text, extra.inline) } : original;
          const prev = msgs[i - 1];
          const thread = conv.platform === "slack" ? m.id.slice(conv.id.length + 1).split(":")[1] : undefined;
          const parent = thread && byID.get(conv.id + ":" + thread);
          const newDay = !prev || !sameDay(prev.sent_at, m.sent_at);
          const grouped = !newDay && prev && prev.sender_id === m.sender_id && prev.is_self === m.is_self &&
            new Date(m.sent_at).getTime() - new Date(prev.sent_at).getTime() < 5 * 60_000;
          return (
            <Fragment key={m.id}>
              {newDay && <div className="day-sep"><span>{dayLabel(m.sent_at)}</span></div>}
              {unreadID === m.id && <div className="chat-unread" role="separator">以下是未读消息</div>}
              <MessageRow m={m} highlighted={highlightedId === m.id} onCollect={() => void collect("message:" + m.id, m.subject || m.text, conv.id, conv.title)
                .then(onNotice).catch(e => onNotice("加入待办失败 · " + e.message))} emojiKeys={check.emoji_keys}
                onAgent={agentReady && onHandoff ? instruction => onHandoff(conv, instruction) : undefined} reactions={prefs.reactions ? extra : undefined}
                onReact={online && prefs.reactions && manual && check.can_react && check.fingerprint
                  ? (key, active) => emotions.react(m.id, key, active, check.fingerprint!) : undefined} prefs={larkx ? prefs : undefined} thread={thread ? (parent ? `${parent.sender_name} · ${parent.text}` : "原消息不在当前记录中") : undefined} images={interactive && !disconnected && (!larkx || source?.state === "ok" || source?.state === "syncing") ? imageCount(m, extension ? "extension" : conv.platform) : 0}
                video={!disconnected && !extension && conv.platform === "feishu" && m.type === "video"}
                onReply={interactive && canReply && canSend && !sending ? () => selectQuote(m) : undefined} showName={isGroup && !m.is_self && !grouped} compact={!!grouped} />
            </Fragment>
          );
        })}
        {outgoing.map(item => {
          if (item.receipt && byID.has(item.receipt)) return null;
          return <div key={item.key} className="msg is-self chat-outgoing">
            <div className="msg-col">
              <div className="bubble">
                {item.quote && <div className="thread-quote">{item.quote}</div>}
                <span className="failed-body">{item.text}</span>
              </div>
              <small role={item.error ? "alert" : "status"} className={item.error ? "composer-err" : ""}>
                {item.error || (item.receipt ? "已发送 · 同步中" : "发送中…")}
                {item.error && <button onClick={async e => {
                  const body = e.currentTarget.closest(".msg-col")?.querySelector(".failed-body");
                  try { await navigator.clipboard.writeText(item.text); onNotice("已复制失败消息"); }
                  catch {
                    if (body) window.getSelection()?.selectAllChildren(body);
                    onNotice("请手动复制失败消息");
                  }
                }}>复制正文</button>}
                {(item.error || item.receipt) && <button onClick={() => dismiss(item.key)} aria-label="收起发送状态"><X size={12} /></button>}
              </small>
            </div>
          </div>;
        })}
      </div>

      {rulesOpen && <MessageRules conv={conv} close={() => setRulesOpen(false)} />}
      {(away || pendingNew) && <div className="chat-return">
        {unreadID && <button onClick={() => jumpTo(unreadID)}>定位未读</button>}
        <button onClick={scrollToEnd}><ArrowDown size={14} />{pendingNew ? "查看新消息" : "回到底部"}</button>
      </div>}
      {busy && <div className="im-quote" role="status">正在发送，请等待结果…</div>}
      <Composer conv={conv} inputRef={composerInputRef} showOutgoing={showOutgoing} dismiss={dismiss} jumpTo={jumpTo} emojiKeys={check.emoji_keys} canAttach={!!check.can_attach} canSend={canSend && (!quote || canReply)} blocked={blocked}
        fingerprint={manual ? check.fingerprint : undefined} retry={manual ? () => setAttempt(n => n + 1) : undefined}
        loadQuote={canLoadQuote ? () => earlier() : undefined} paging={paging}
        initialBlocked={initialBlocked} loadError={err} reloading={reloading} reloadMessages={() => void loadMessages(true)}
        baseline={baseline} uncertain={uncertain}
        store={store} text={text} sendError={error} review={review} confirm={quoteReady ? () => selectQuote(original) : undefined}
        quote={review && original ? original : quote} clearQuote={() => selectQuote()} busy={sending} setBusy={setAttaching} onSent={() => { onSent(); pinned.current = true; setRefresh((n) => n + 1); }} />
    </section>
  );
}

function imageCount(m: Message, platform: string) {
  if (platform === "feishu" && m.type === "video") return 0; // cover belongs to the player
  if (platform === "feishu" && m.type === "text" && !m.text) return m.image_count || 1;
  if (platform === "extension") return m.image_count || 0;
  if (m.image_count) return m.image_count;
  if (m.type === "image" && m.text !== "[表情]") return 1;
  return platform === "discord" && m.type === "file" && /\.(png|jpe?g|webp|gif)$/im.test(m.text) ? 1 : 0;
}

function mediaPath(m: Message) {
  return `/api/conversations/${encodeURIComponent(m.conversation_id)}/messages/${encodeURIComponent(m.id)}`;
}

function VideoPreview({ m }: { m: Message }) {
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const url = `${mediaPath(m)}/video?v=${attempt}`;
  if (failed) return <div className="im-video-error">
    <span>播放失败，请检查飞书权限或下载后播放。</span>
    <button className="btn btn-ghost" onClick={() => { setAttempt(attempt + 1); setFailed(false); }}>重试</button>
    <a className="btn btn-ghost" href={url} download={m.text.replace(/^\[视频\]\s*/, "") || "视频"}>下载视频</a>
  </div>;
  return <video className="im-video" aria-label="飞书视频" controls playsInline preload="none"
    poster={`${mediaPath(m)}/images/0?v=${attempt}`} src={url} onError={() => setFailed(true)} />;
}

function Preview({ m, index, enabled = true }: { m: Message; index: number; enabled?: boolean }) {
  const [revealed, setRevealed] = useState(false);
  const [gallery, open] = useState<{ urls: string[]; start: number }>();
  const sticker = m.type === "sticker";
  const [failed, setFailed] = useState(false);
  const [attempt, retry] = useState(0);
  const url = `${mediaPath(m)}/images/${index}?v=${attempt}`;
  if (!enabled && !revealed) return <button className="im-reveal" onClick={() => setRevealed(true)}>
    <ImageIcon size={14} />{sticker ? "查看表情包" : "查看图片"}
  </button>;
  if (failed) return <button className="im-reveal" onClick={() => { retry(attempt + 1); setFailed(false); }}>{sticker ? "表情包" : "图片"}加载失败 · 重试</button>;
  return (
    <div className={sticker ? "im-photo is-sticker" : "im-photo"}>
      <button type="button" aria-label="查看大图" onClick={e => {
        const images = e.currentTarget.closest(".thread-body")?.querySelectorAll<HTMLImageElement>(".im-photo > button > img");
        const urls = Array.from(images ?? [], img => img.getAttribute("src") || "").filter(Boolean);
        open({ urls: urls.length ? urls : [url], start: Math.max(0, urls.indexOf(url)) });
      }}>
        <img loading="lazy" src={url} alt={sticker ? "表情包" : "消息图片"} onError={() => setFailed(true)} />
      </button>
      {gallery && <Gallery {...gallery} close={() => open(undefined)} />}
    </div>
  );
}

function MessageRow({ onCollect, m, highlighted = false, thread, showName, compact, images, video, onReply, prefs, reactions, onReact, onAgent, emojiKeys }: { onCollect: () => void; highlighted?: boolean; onAgent?: (text: string) => void; emojiKeys?: string[]; reactions?: Emotions; onReact?: (key: string, active: boolean) => Promise<void>; prefs?: ReturnType<typeof useFeishuDisplay>; video: boolean; thread?: string; images: number; onReply?: () => void; m: Message; showName: boolean; compact: boolean }) {
  if (m.type === "system") return <div className="msg-system">{m.text}</div>;
  const Icon = TYPE_ICON[m.type];
  const bubble = (
    <div className={`bubble type-${m.type}${m.mentions_me ? " is-mention" : ""}`}>
      {thread && <div className="thread-quote">线程回复 · {thread}</div>}
      {m.subject && <div className="bubble-subject">{m.subject}</div>}
      {!video && !images && Icon && <Icon size={14} className="bubble-icon" />}
      {video && <VideoPreview m={m} />}
      {prefs ? <FeishuBody message={m} images={images} prefs={prefs}
        renderImage={(i, enabled) => <Preview key={i + "-" + enabled} m={m} index={i} enabled={enabled} />} /> : <>
        {!video && (!images || m.text !== "[图片]") && <span className="bubble-text">{m.text}</span>}
        {Array.from({ length: images }, (_, i) => <Preview key={i} m={m} index={i} />)}
      </>}
    </div>
  );
  return (
    <div data-mid={m.id} data-highlighted={highlighted ? "true" : undefined} className={`msg${prefs ? " chat-message" : ""}${m.is_self ? " is-self" : ""}${compact ? " is-compact" : ""}`}>
      <div className="msg-col">
        {showName && <div className="msg-name">{m.sender_name}</div>}
        {prefs ? <FeishuReactions onCollect={onCollect} message={m} value={reactions} keys={emojiKeys} onReact={onReact} onReply={onReply} onAgent={onAgent}>
          {bubble}
        </FeishuReactions> : bubble}
      </div>
      {!prefs && <button className="icon-btn im-reply" aria-label="加入待办" title="加入待办" onClick={onCollect}><ListPlus size={15}/></button>}
      {!prefs && m.text && <Contribute text={m.text} source={("消息 · " + (m.sender_name || "") + " · " + m.id).slice(0, 300)} compact />}
      {!prefs && onReply && <button className="icon-btn im-reply" aria-label="引用回复" title="引用回复" onClick={onReply}>
        <Reply size={15} />
      </button>}
      {!prefs && <time className="msg-time" dateTime={m.sent_at}>{clockTime(m.sent_at)}</time>}
    </div>
  );
}

function quoteLabel(conv: Conversation, q?: Message) {
  if (!q) return undefined;
  const topic = conv.source === "extension:larkx:larkx";
  const preview = topic ? feishuPreview(q.text) : q.text;
  return `${q.is_self ? "自己" : q.sender_name || "对方"} · ${(preview || (q.type === "sticker" ? "[表情包]" : "[图片]")).replace(/\s+/g, " ").slice(0, 100)}`;
}

function Composer({ inputRef, loadQuote, paging, initialBlocked, loadError, reloading, reloadMessages, baseline, uncertain, store, text, sendError, review, confirm, conv, showOutgoing, dismiss, jumpTo, emojiKeys, canAttach, canSend, blocked, fingerprint, retry, onSent, quote, clearQuote, busy, setBusy }: {
  inputRef: RefObject<HTMLTextAreaElement>;
  loadQuote?: () => void; paging: boolean;
  initialBlocked: boolean; loadError: string; reloading: boolean; reloadMessages: () => void;
  baseline: string; uncertain?: UncertainSend<Message>;
  store: ReturnType<typeof replyDraft>; text: string; sendError: string; review?: string; confirm?: () => void;
  showOutgoing: (item: Outgoing) => void; dismiss: (key: string) => void;
  jumpTo: (id: string) => void; emojiKeys?: string[]; canAttach: boolean;
  fingerprint?: string; retry?: () => void;
  conv: Conversation; canSend: boolean; blocked?: string; onSent: () => void; quote?: Message; clearQuote: () => void;
  busy: boolean; setBusy: (busy: boolean) => void;
}) {
  const setText = (value: string) => store.edit(value, store.snapshot().quote);
  const input = inputRef;
  const reviewArea = useRef<HTMLDivElement>(null);
  const uncertainArea = useRef<HTMLDivElement>(null);
  const guardReloadBtn = useRef<HTMLButtonElement>(null);
  const topic = !!quote && conv.source === "extension:larkx:larkx";
  const summary = quoteLabel(conv, quote);
  const [sent, setSent] = useState<"chat" | "topic">();
  useEffect(() => {
    if (!sent) return;
    const timer = setTimeout(() => setSent(undefined), 4000);
    return () => clearTimeout(timer);
  }, [sent]);
  useEffect(() => { if (quote && !review) { input.current?.focus(); setSent(undefined); } }, [quote, review, input]);
  const [err, setErr] = useState("");
  const removeQuote = () => { clearQuote(); input.current?.focus(); };

  const draft = !canSend && conv.platform === "feishu";
  const [copied, setCopied] = useState(false);
  const disabled = !canSend;
  const checking = !!retry && !canSend && !fingerprint && !blocked;
  const copy = async () => {
    try { await navigator.clipboard.writeText(text); setCopied(true); setErr(""); }
    catch { input.current?.select(); setErr("请手动复制已选中的草稿"); }
  };

  const gate = evaluateSendGate({
    canSend: !disabled,
    initialBlocked,
    hasUncertain: !!uncertain,
    hasReview: !!review,
    busy,
    text,
  });

  const deliver = async (
    ticket: { key: string; finish: (error?: string, uncertain?: boolean) => void },
    payloadText: string,
    payloadQuote: Message | undefined,
    instant: boolean,
  ) => {
    setErr("");
    const payloadSummary = quoteLabel(conv, payloadQuote);
    const payloadTopic = !!payloadQuote && conv.source === "extension:larkx:larkx";
    const item = { key: ticket.key, text: payloadText, quote: payloadSummary };
    if (instant) {
      store.setOutgoing(prev => prev.filter(x => !(x.error && x.text === payloadText && x.quote === payloadSummary && x.key !== item.key)));
      showOutgoing(item);
      setSent(undefined);
      input.current?.focus();
    }
    let result;
    try {
      result = await api.send(conv.id, payloadText, item.key, payloadQuote?.id, fingerprint);
    } catch (e) {
      const unknown = !(e instanceof ApiError) || [409, 504].includes(e.status);
      if (instant) showOutgoing({ ...item, error: unknown ? "结果未确认，请先核对飞书" : "发送失败" });
      if (fingerprint && e instanceof ApiError && [403, 502].includes(e.status)) retry?.();
      ticket.finish(e instanceof ApiError && e.status === 501 ? "该渠道暂不支持发送"
        : e instanceof ApiError && e.status === 409 ? "这条消息还在发送中，请稍候"
        : e instanceof ApiError && e.status === 504 ? e.message
        : `${unknown ? "结果未确认，请先核对" : "发送失败"}：${(e as Error).message}`, unknown);
      if (unknown) requestAnimationFrame(() => uncertainArea.current?.focus());
      return;
    }
    if (instant) {
      if (result?.message_id) showOutgoing({ ...item, receipt: result.message_id });
      else dismiss(item.key);
    }
    ticket.finish();
    if (payloadTopic || !result?.message_id) setSent(payloadTopic ? "topic" : "chat");
    onSent();
  };

  const submit = async () => {
    if (!gate.allowed) {
      if (gate.reason === "uncertain") uncertainArea.current?.focus();
      else if (gate.reason === "loading_or_error") guardReloadBtn.current?.focus();
      else if (gate.reason === "review") reviewArea.current?.focus();
      return;
    }
    const t = text.trim();
    const instant = !!fingerprint && conv.source === "extension:larkx:larkx";
    const ticket = store.begin(JSON.stringify([quote?.id, t]), newOpKey, instant, {
      guardUncertain: true,
      text: t,
      quote,
      baseline,
    });
    if (!ticket) {
      if (store.snapshot().uncertain) uncertainArea.current?.focus();
      return;
    }
    await deliver(ticket, t, quote, instant);
  };

  const retryUncertain = async () => {
    if (busy || disabled || initialBlocked || !uncertain) return;
    const instant = !!fingerprint && conv.source === "extension:larkx:larkx";
    const ticket = store.retryUncertain(instant);
    if (!ticket) return;
    await deliver(ticket, ticket.text, ticket.quote, instant);
    if (!store.snapshot().uncertain) requestAnimationFrame(() => input.current?.focus());
  };

  const acknowledgeUncertain = () => {
    if (busy) return;
    store.acknowledge();
    requestAnimationFrame(() => input.current?.focus());
  };

  const uncertainChanged = !!uncertain && (text.trim() !== uncertain.text || quote !== uncertain.quote);
  const uncertainStale = !!uncertain && !!uncertain.baseline && uncertain.baseline !== baseline;
  const hardDisabled = !text.trim() && !busy && !uncertain;
  const softBlocked = busy || !!uncertain || initialBlocked || !!review;

  return (
    <>
    {uncertain && <div className="im-quote quote-review uncertain-review" ref={uncertainArea} role="alert" tabIndex={-1}>
      <span>
        {busy ? "正在用原请求号重试…" : `${uncertain.error || "发送结果未确认，请先核对"} · 原消息「${uncertain.text.slice(0, 60)}${uncertain.text.length > 60 ? "…" : ""}」`}
        {uncertainStale ? "（期间会话有新消息，请先确认是否已送达）" : ""}
        {uncertainChanged ? "（输入框新稿已保留）" : ""}
      </span>
      <button type="button" className="btn btn-ghost" aria-disabled={busy || disabled || initialBlocked || undefined}
        onClick={() => void retryUncertain()}>{busy ? "重试中…" : "原号重试"}</button>
      <button type="button" className="btn btn-ghost" aria-disabled={busy || undefined}
        onClick={acknowledgeUncertain}>已核对，继续编辑</button>
    </div>}
    {quote && review ? <div className="im-quote quote-review" ref={reviewArea} role="group" aria-label={review} tabIndex={-1}>
      <span role="status">{review} · {summary}</span>
      {loadError && <button type="button" className="btn btn-ghost" aria-disabled={reloading || undefined} onClick={() => { if (!reloading) reloadMessages(); }}>{reloading ? "加载中…" : "重新加载"}</button>}
      {loadQuote && <button type="button" className="btn btn-ghost" aria-disabled={paging || undefined} onClick={() => { if (!paging) loadQuote(); }}>{paging ? "加载中…" : "加载更早消息"}</button>}
      <button type="button" className="btn btn-ghost" disabled={!confirm || !canSend || busy} onClick={confirm}>沿用引用</button>
      <button type="button" className="btn btn-ghost" disabled={busy} onClick={removeQuote}>去引用</button>
    </div> : quote && <div className="im-quote">
      <Reply size={14} /><button className="quote-target" title="定位原消息" onClick={() => jumpTo(quote.id)}>
        {topic ? "回复到话题" : "回复"} · {summary}</button>
      <button className="icon-btn" aria-label="取消引用" disabled={busy} onClick={removeQuote}><X size={14} /></button>
    </div>}
    {initialBlocked && !disabled && <div className="im-quote thread-send-guard" role="status">
      <span>{loadError ? "消息加载失败，请先重新加载后再发送（草稿已保留）" : "正在加载最新消息，加载完成前暂不发送（草稿已保留）"}</span>
      {loadError && <button ref={guardReloadBtn} type="button" className="btn btn-ghost btn-sm" aria-disabled={reloading || undefined}
        onClick={() => { if (!reloading) reloadMessages(); }}>{reloading ? "重新加载中…" : "重新加载"}</button>}
    </div>}
    {sent && <div role="status" className="im-quote"><Check size={14} />{sent === "topic" ? "已回复到话题" : "已发送，消息记录随同步更新"}</div>}
    {disabled && ["feishu", "qq", "discord", "telegram", "slack", "wecom", "dingtalk"].includes(conv.platform) && <div className="im-quote">
      {checking ? "正在检查此会话的发送权限…" : conv.platform === "feishu" ? blocked || "飞书消息只读，可复制草稿" : conv.platform === "dingtalk" ? "需启用 dingtalk.send 且会话回复地址仍有效，重启后需收到新消息" :
        <>需启用 {conv.platform}.send 并连接渠道</>}
      {retry && !checking && <button className="btn btn-ghost btn-sm" onClick={retry}>重新检查</button>}
    </div>}
    <div className={`composer${fingerprint ? " chat-composer" : ""}${disabled && !draft ? " is-disabled" : ""}`} title={disabled && !checking ? blocked || "此会话当前只读" : undefined}>
      <textarea
        rows={1}
        value={text}
        ref={input} disabled={disabled && !draft && !checking} readOnly={busy && !fingerprint}
        placeholder={checking ? "输入回复…" : draft ? "起草回复，复制后在飞书发送" : disabled ? ["notification", "extension"].includes(conv.platform) ? "请在原应用中回复" : `请在${PLATFORM[conv.platform].label}客户端回复` : `回复 ${conv.title}${["discord", "telegram", "wecom", "dingtalk"].includes(conv.platform) ? "（以机器人身份）" : "（Enter 发送，Shift+Enter 换行）"}`}
        onChange={(e) => { setText(e.target.value); setCopied(false); setSent(undefined); }}
        onKeyDown={(e) => {
          if (!busy && quote && e.key === "Escape" && !e.nativeEvent.isComposing) { e.preventDefault(); removeQuote(); }
          if (!disabled) sendOnEnter(e, submit);
        }}
      />
      {conv.source === "extension:larkx:larkx" && canSend && <EmojiPicker insert keys={emojiKeys} disabled={busy} onPick={symbol => {
        const el = input.current;
        if (!el) return;
        const start = el.selectionStart;
        const pos = start + symbol.length;
        setText(text.slice(0, start) + symbol + text.slice(el.selectionEnd));
        setSent(undefined);
        el.focus();
        requestAnimationFrame(() => el.setSelectionRange(pos, pos));
      }} />}
      {canAttach && canSend && fingerprint && !quote && <AttachmentPicker key={fingerprint} id={conv.id} title={conv.title}
        fingerprint={fingerprint} busy={busy} setBusy={setBusy} onSent={() => { setSent("chat"); onSent(); }} />}
      {(err || (!uncertain && sendError)) && <span role="alert" className="composer-err">{err || sendError}</span>}
      {checking ? <span className="composer-hint">检查中</span> : draft ? (
        <button className="btn btn-ghost" disabled={!text.trim()} onClick={copy}><Copy size={14} />{copied ? "已复制" : "复制草稿"}</button>
      ) : disabled ? (
        <span className="composer-hint"><ExternalLink size={13} /> 只读</span>
      ) : (
        <button type="button" className="btn btn-primary" disabled={hardDisabled} aria-disabled={softBlocked || undefined} onClick={submit} aria-label="发送">
          <SendHorizontal size={14} />
        </button>
      )}
    </div>
    </>
  );
}
