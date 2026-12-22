import { tr } from "@life-agent/language/locale";
import { createReplyDrafts, type Outgoing } from "../packages/composer/replyDraft";
import { sendOnEnter } from "../packages/composer";
import { createTailTracker } from "../packages/session-sync";
import { Md } from "../lib/md";
import { collect } from "./PersonalPage";
import { AttachmentPicker } from "./ChatMedia";
import { Gallery, useGallery } from "../packages/gallery";
import "./ChatTools.css";
import { TriageHint } from "./InboxTriage";
import { Contribute } from "./Knowledge";
import { FeishuBody, feishuPreview, messagePreview, FeishuSettings, useFeishuDisplay } from "./FeishuContent";
import { EmojiPicker, FeishuReactions, useEmotions, type Emotions } from "./FeishuReactions";
import { inlineEmotions } from "../lib/feishuEmoji";
import { MessageRules } from "./MessageRules";
import { ListPlus, ArrowDown, Workflow, Bot, Check, Copy, ExternalLink, FileText, Image as ImageIcon, Link2, Mic, Reply, SendHorizontal, Video, X } from "lucide-react";
import { Fragment, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { api, ApiError, newOpKey } from "../api";
import { PLATFORM } from "../platform";
import { clockTime, dayLabel, sameDay } from "../lib/time";
import type { Conversation, Message, Source } from "../types";

const replyDraft = createReplyDrafts<Message>();

const byTime = (a: Message, b: Message) => Date.parse(a.sent_at) - Date.parse(b.sent_at);

const TYPE_ICON: Partial<Record<Message["type"], typeof FileText>> = {
  image: ImageIcon, file: FileText, voice: Mic, video: Video, link: Link2,
};

export function Thread({ conv, source, pending = 0, version, onDone, onSent, agentReady = false, onHandoff, receipt, onNotice }: {
  receipt?: { at: number };
  onNotice: (text: string) => void;
  conv: Conversation;
  source?: Source;
  pending?: number;
  version: number;
  onDone: (c: Conversation, seenAt?: string) => void;
  onSent: () => void;
  agentReady?: boolean;
  onHandoff?: (c: Conversation, instruction?: string) => void;
}) {
  const [rulesOpen, setRulesOpen] = useState(false);
  const destination = JSON.stringify([conv.source, conv.id]);
  const store = useMemo(() => replyDraft(destination), [destination]);
  const { quote, text, busy, error, outgoing } = useSyncExternalStore(store.subscribe, store.snapshot);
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
      error => { if (active) setCheck({ error: error.message || tr("暂时无法检查飞书发送权限") }); },
    );
    return () => { active = false; };
  }, [manual, conv.id, attempt]);
  const canSend = manual ? !!check.fingerprint :
    !disconnected && conv.can_send && (extension || conv.platform === "feishu" ? source?.can_send !== false : true);
  const canReply = !extension || (larkx && manual && !!check.can_reply);
  const blocked = disconnected ? tr("仅历史消息，重新连接来源后可加载媒体")
    : manual ? check.error : source?.can_login ? tr("请先扫码登录飞书") : source?.send_blocked;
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
  const [err, setErr] = useState("");
  const scroller = useRef<HTMLDivElement>(null);
  // MessagesPage keys this component by conversation ID.
  const [paging, setPaging] = useState(false);
  const [pageError, setPageError] = useState("");
  const [refresh, setRefresh] = useState(0);
  const [pendingNew, setPendingNew] = useState(false);
  const [away, setAway] = useState(false);
  const [entry] = useState(() => ({ count: conv.unread, at: Date.parse(conv.last_message_at) }));
  const [unreadID, setUnreadID] = useState("");
  const pinned = useRef(true);
  const tail = useMemo(() => createTailTracker(pinned, 48), []);
  const jumpTo = (id: string) => {
    const row = Array.from(scroller.current?.querySelectorAll<HTMLElement>("[data-mid]") ?? []).find(el => el.dataset.mid === id);
    if (!row) return;
    row.scrollIntoView({ block: "center" });
    if (!window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      row.querySelector(".bubble")?.animate?.([{ backgroundColor: "var(--accent-soft)", boxShadow: "0 0 0 2px var(--accent)" }, {}], 1200);
    }
  };
  useEffect(() => {
    if (!entry.count || unreadID || !msgs.length) return;
    const before = msgs.filter(m => !m.is_self && m.type !== "system" && Date.parse(m.sent_at) <= entry.at);
    if (before.length >= entry.count) setUnreadID(before[before.length - entry.count].id);
  }, [msgs, entry, unreadID]);
  const anchor = useRef<{ row: Element; top: number }>();
  const scrollToEnd = () => {
    const el = scroller.current;
    pinned.current = true;
    if (el) tail.align(el);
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

  useEffect(() => {
    let live = true;
    api.messages(conv.id)
      .then((rows) => {
        if (!live) return;
        setErr("");
        setHistory((prev) => {
          const fresh = { msgs: rows, more: rows.length === 50 };
          if (!prev.msgs.length) return fresh;
          // Retain older pages unless a full page arrived while offline.
          const merged = new Map(prev.msgs.map((m) => [m.id, m]));
          if (fresh.more && !rows.some((m) => merged.has(m.id))) return fresh;
          for (const row of rows) merged.set(row.id, row);
          const msgs = Array.from(merged.values()).sort(byTime);
          return { msgs, more: prev.more };
        });
      })
      .catch((e) => live && setErr(String(e.message ?? e)))
      .finally(() => live && setLoading(false));
    return () => { live = false; };
  }, [conv.id, version, refresh]);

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
      onNotice(tr("当前飞书连接无法同步已读"));
      return;
    }
    const target = [...msgs].reverse().find(m => !m.is_self && m.type !== "system" && Date.parse(m.sent_at) <= receipt.at);
    if (target) api.readReceipt(conv.id, target.id, check.fingerprint).catch(() => onNotice(tr("飞书已读同步未确认，请在飞书核对")));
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
      tail.align(el);
    } else if (latest !== lastID.current) {
      setPendingNew(true);
    }
    lastID.current = latest;
  }, [msgs, prefs, emotions.values, outgoing.length]);

  const byID = new Map(msgs.map((m) => [m.id, m]));
  const original = quote && byID.get(quote.id);
  const quoteReady = !loading && !err && original && original.type !== "system" && original.conversation_id === conv.id && original.sender_id === quote?.sender_id;
  const canLoadQuote = !loading && !err && !original && more;
  const review = quote && (confirmed !== quote || !quoteReady)
    ? loading ? tr("正在核对引用…") : err ? tr("无法核对引用") : canLoadQuote ? pageError || tr("原消息不在已加载的记录中") : !quoteReady ? tr("未找到原消息") : tr("继续引用这条消息？")
    : undefined;
  const isGroup = conv.kind === "group";
  const p = PLATFORM[conv.platform];

  return (
    <section className="thread" aria-label={conv.title}>
      <header className="thread-head">
        <div className="thread-title">
          <span className="thread-name">{conv.title}</span>
          <span className="thread-meta">
            <span className="thread-chip" style={{ color: p.color }}>{p.label}</span>
            {conv.platform === "notification" ? tr("通知摘要 · 只读") : conv.kind === "group" ? tr("群聊") : conv.kind === "p2p" ? tr("私聊") : tr("邮件")}
            {conv.platform !== "notification" && conv.source.includes(":") ? ` · ${conv.source.split(":")[1]}` : ""}
          </span>
        </div>
        <div className="thread-actions">
          {larkx && <FeishuSettings />}
          {onHandoff && <button className="btn btn-ghost" title={tr("消息规则")} aria-label={tr("消息规则")} onClick={() => setRulesOpen(true)}>
            <Workflow size={14} /><span className="btn-label">{tr("消息规则")}</span>
          </button>}
          {onHandoff && (agentReady ?
            <button className="btn btn-ghost btn-agent" onClick={() => onHandoff(conv)}
              title={tr("带着这个会话的上下文，把事情交给 Agent")}>
              <Bot size={14} /> <span className="btn-label">{tr("交给 Agent")}</span>
            </button> :
            <a className="btn btn-ghost btn-agent" href="#/settings?setup=agent" aria-label={tr("检查 AI 工具与项目")} title={tr("检查 AI 工具与项目")}>
              <Bot size={14} /> <span className="btn-label">{tr("检查工具")}</span>
            </a>
          )}
          {(conv.needs_attention || conv.tier) && (
            <button className="btn btn-ghost" onClick={() => onDone(conv, msgs.length ? msgs[msgs.length - 1].sent_at : conv.last_message_at)} title={tr("从分拣列表移除")}>
              <Check size={14} /> {tr("标记已处理")}
            </button>
          )}
        </div>
      </header>

      <TriageHint conv={conv} />
      {pending > 0 && <a className="thread-review" href={`#/agents?tab=runs&conversation=${encodeURIComponent(conv.id)}`}>
        <Workflow size={14} />{tr("此会话有")} {pending} {tr("项工作流待确认")}<span>{tr("查看记录 →")}</span>
      </a>}
      <div className="thread-body" ref={scroller}
        onLoadCapture={e => tail.align(e.currentTarget)}
        onWheel={e => { if (e.deltaY < 0) nearTop(e.currentTarget); }}
        onScroll={e => {
          const el = e.currentTarget;
          tail.scroll(el);
          setAway(!pinned.current);
          if (pinned.current) setPendingNew(false);
          else nearTop(el);
        }}>
        {!loading && more && <div className="thread-history">
          <button className="btn btn-ghost btn-sm" disabled={paging} onClick={() => earlier()}>{paging ? tr("正在加载历史消息…") : pageError ? tr("重试") : tr("加载更早消息")}</button>
          {pageError && <span className="composer-err" role="alert">{pageError}</span>}
        </div>}
        {loading && <div className="thread-empty">{tr("加载中…")}</div>}
        {!loading && err && <div className="thread-empty error">{tr("加载失败：")}{err}</div>}
        {!loading && !err && !paging && msgs.length === 0 && <div className="thread-empty">{tr("暂无消息")}</div>}
        {msgs.map((original, i) => {
          const extra = emotions.values[original.id];
          const m = !larkx && conv.platform === "feishu"
            ? { ...original, text: feishuPreview(original.text, original.type) }
            : extra?.inline ? { ...original, text: inlineEmotions(original.text, extra.inline) } : original;
          const prev = msgs[i - 1];
          const thread = conv.platform === "slack" ? m.id.slice(conv.id.length + 1).split(":")[1] : undefined;
          const parent = thread && byID.get(conv.id + ":" + thread);
          const newDay = !prev || !sameDay(prev.sent_at, m.sent_at);
          const grouped = !newDay && prev && prev.sender_id === m.sender_id && prev.is_self === m.is_self &&
            new Date(m.sent_at).getTime() - new Date(prev.sent_at).getTime() < 5 * 60_000;
          return (
            <Fragment key={m.id}>
              {newDay && <div className="day-sep"><span>{dayLabel(m.sent_at)}</span></div>}
              {unreadID === m.id && <div className="chat-unread" role="separator">{tr("以下是未读消息")}</div>}
              <MessageRow m={m} onCollect={() => void collect("message:" + m.id, m.subject || (larkx ? feishuPreview(m.text, m.type) : m.text), conv.id, conv.title)
                .then(onNotice).catch(e => onNotice(tr("加入待办失败 ·") + " " + e.message))} emojiKeys={check.emoji_keys}
                onAgent={agentReady && onHandoff ? instruction => onHandoff(conv, instruction) : undefined} reactions={prefs.reactions ? extra : undefined}
                onReact={online && prefs.reactions && manual && check.can_react && check.fingerprint
                  ? (key, active) => emotions.react(m.id, key, active, check.fingerprint!) : undefined} prefs={larkx ? prefs : undefined} thread={thread ? (parent ? `${parent.sender_name} · ${parent.text}` : tr("原消息不在当前记录中")) : undefined} images={interactive && !disconnected && (!larkx || source?.state === "ok" || source?.state === "syncing") ? imageCount(m, extension ? "extension" : conv.platform) : 0}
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
              <small role="status" className={item.error ? "composer-err" : ""}>
                {item.error || (item.receipt ? tr("已发送 · 同步中") : tr("发送中…"))}
                {item.error && <button onClick={async e => {
                  const body = e.currentTarget.closest(".msg-col")?.querySelector(".failed-body");
                  try { await navigator.clipboard.writeText(item.text); onNotice(tr("已复制失败消息")); }
                  catch {
                    if (body) window.getSelection()?.selectAllChildren(body);
                    onNotice(tr("请手动复制失败消息"));
                  }
                }}>{tr("复制正文")}</button>}
                {(item.error || item.receipt) && <button onClick={() => dismiss(item.key)} aria-label={tr("收起发送状态")}><X size={12} /></button>}
              </small>
            </div>
          </div>;
        })}
      </div>

      {rulesOpen && <MessageRules conv={conv} close={() => setRulesOpen(false)} />}
      {(away || pendingNew) && <div className="chat-return">
        {unreadID && <button onClick={() => jumpTo(unreadID)}>{tr("定位未读")}</button>}
        <button onClick={scrollToEnd}><ArrowDown size={14} />{pendingNew ? tr("查看新消息") : tr("回到底部")}</button>
      </div>}
      {busy && <div className="im-quote" role="status">{tr("正在发送，请等待结果…")}</div>}
      <Composer conv={conv} showOutgoing={showOutgoing} dismiss={dismiss} jumpTo={jumpTo} emojiKeys={check.emoji_keys} canAttach={!!check.can_attach} canSend={canSend && (!quote || canReply)} blocked={blocked}
        fingerprint={manual ? check.fingerprint : undefined} retry={manual ? () => setAttempt(n => n + 1) : undefined}
        loadQuote={canLoadQuote ? () => earlier() : undefined} paging={paging}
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
    <span>{tr("播放失败，请检查飞书权限或下载后播放。")}</span>
    <button className="btn btn-ghost" onClick={() => { setAttempt(attempt + 1); setFailed(false); }}>{tr("重试")}</button>
    <a className="btn btn-ghost" href={url} download={m.text.replace(/^\[视频\]\s*/, "") || tr("视频")}>{tr("下载视频")}</a>
  </div>;
  return <video className="im-video" aria-label={tr("飞书视频")} controls playsInline preload="none"
    poster={`${mediaPath(m)}/images/0?v=${attempt}`} src={url} onError={() => setFailed(true)} />;
}

function Preview({ m, index, enabled = true }: { m: Message; index: number; enabled?: boolean }) {
  const [revealed, setRevealed] = useState(false);
  const { gallery, show, close } = useGallery();
  const sticker = m.type === "sticker";
  const [failed, setFailed] = useState(false);
  const [attempt, retry] = useState(0);
  const url = `${mediaPath(m)}/images/${index}?v=${attempt}`;
  if (!enabled && !revealed) return <button className="im-reveal" onClick={() => setRevealed(true)}>
    <ImageIcon size={14} />{sticker ? tr("查看表情包") : tr("查看图片")}
  </button>;
  if (failed) return <button className="im-reveal" onClick={() => { retry(attempt + 1); setFailed(false); }}>{sticker ? tr("表情包") : tr("图片")}{tr("加载失败 · 重试")}</button>;
  return (
    <div className={sticker ? "im-photo is-sticker" : "im-photo"}>
      <button type="button" aria-label={tr("查看大图")} onClick={e => {
        const images = e.currentTarget.closest(".thread-body")?.querySelectorAll<HTMLImageElement>(".im-photo > button > img");
        const urls = Array.from(images ?? [], img => img.getAttribute("src") || "").filter(Boolean);
        show(urls.length ? urls : [url], Math.max(0, urls.indexOf(url)));
      }}>
        <img loading="lazy" src={url} alt={sticker ? tr("表情包") : tr("消息图片")} onError={() => setFailed(true)} />
      </button>
      {gallery && <Gallery {...gallery} close={close} />}
    </div>
  );
}

function MessageRow({ onCollect, m, thread, showName, compact, images, video, onReply, prefs, reactions, onReact, onAgent, emojiKeys }: { onCollect: () => void; onAgent?: (text: string) => void; emojiKeys?: string[]; reactions?: Emotions; onReact?: (key: string, active: boolean) => Promise<void>; prefs?: ReturnType<typeof useFeishuDisplay>; video: boolean; thread?: string; images: number; onReply?: () => void; m: Message; showName: boolean; compact: boolean }) {
  if (m.type === "system") return <div className="msg-system">{prefs ? feishuPreview(m.text) : m.text}</div>;
  const Icon = TYPE_ICON[m.type];
  const bubble = (
    <div className={`bubble type-${m.type}${m.mentions_me ? " is-mention" : ""}`}>
      {thread && <div className="thread-quote">{tr("线程回复 ·")} {thread}</div>}
      {m.subject && <div className="bubble-subject">{m.subject}</div>}
      {!video && !images && Icon && <Icon size={14} className="bubble-icon" />}
      {video && <VideoPreview m={m} />}
      {prefs ? <FeishuBody message={m} images={images} prefs={prefs}
        renderImage={(i, enabled) => <Preview key={i + "-" + enabled} m={m} index={i} enabled={enabled} />} /> : <>
        {!video && (!images || m.text !== "[图片]") && (m.type === "text" || m.type === "card"
          ? <Md text={m.text} fallback={<span className="bubble-text">{m.text}</span>}/>
          : <span className="bubble-text">{m.text}</span>)}
        {Array.from({ length: images }, (_, i) => <Preview key={i} m={m} index={i} />)}
      </>}
    </div>
  );
  return (
    <div data-mid={m.id} className={`msg${prefs ? " chat-message" : ""}${m.is_self ? " is-self" : ""}${compact ? " is-compact" : ""}`}>
      <div className="msg-col">
        {showName && <div className="msg-name">{m.sender_name}</div>}
        {prefs ? <FeishuReactions onCollect={onCollect} message={m} value={reactions} keys={emojiKeys} onReact={onReact} onReply={onReply} onAgent={onAgent}>
          {bubble}
        </FeishuReactions> : bubble}
      </div>
      {!prefs && <button className="icon-btn im-reply" aria-label={tr("加入待办")} title={tr("加入待办")} onClick={onCollect}><ListPlus size={15}/></button>}
      {!prefs && m.text && <Contribute text={m.text} source={("消息 · " + (m.sender_name || "") + " · " + m.id).slice(0, 300)} compact />}
      {!prefs && onReply && <button className="icon-btn im-reply" aria-label={tr("引用回复")} title={tr("引用回复")} onClick={onReply}>
        <Reply size={15} />
      </button>}
      {!prefs && <time className="msg-time" dateTime={m.sent_at}>{clockTime(m.sent_at)}</time>}
    </div>
  );
}

function Composer({ loadQuote, paging, store, text, sendError, review, confirm, conv, showOutgoing, dismiss, jumpTo, emojiKeys, canAttach, canSend, blocked, fingerprint, retry, onSent, quote, clearQuote, busy, setBusy }: {
  loadQuote?: () => void; paging: boolean;
  store: ReturnType<typeof replyDraft>; text: string; sendError: string; review?: string; confirm?: () => void;
  showOutgoing: (item: Outgoing) => void; dismiss: (key: string) => void;
  jumpTo: (id: string) => void; emojiKeys?: string[]; canAttach: boolean;
  fingerprint?: string; retry?: () => void;
  conv: Conversation; canSend: boolean; blocked?: string; onSent: () => void; quote?: Message; clearQuote: () => void;
  busy: boolean; setBusy: (busy: boolean) => void;
}) {
  const setText = (value: string) => store.edit(value, store.snapshot().quote);
  const input = useRef<HTMLTextAreaElement>(null);
  const reviewArea = useRef<HTMLDivElement>(null);
  const topic = !!quote && conv.source === "extension:larkx:larkx";
  const preview = quote && messagePreview(quote.text, topic || conv.platform === "feishu");
  const summary = quote && `${quote.is_self ? tr("自己") : quote.sender_name || tr("对方")} · ${(preview || (quote.type === "sticker" ? tr("[表情包]") : tr("[图片]"))).replace(/\s+/g, " ").slice(0, 100)}`;
  const [sent, setSent] = useState<"chat" | "topic">();
  useEffect(() => {
    if (!sent) return;
    const timer = setTimeout(() => setSent(undefined), 4000);
    return () => clearTimeout(timer);
  }, [sent]);
  useEffect(() => { if (quote && !review) { input.current?.focus(); setSent(undefined); } }, [quote, review]);
  const [err, setErr] = useState("");
  const removeQuote = () => { clearQuote(); input.current?.focus(); };

  const draft = !canSend && conv.platform === "feishu";
  const [copied, setCopied] = useState(false);
  const disabled = !canSend;
  const checking = !!retry && !canSend && !fingerprint && !blocked;
  const copy = async () => {
    try { await navigator.clipboard.writeText(text); setCopied(true); setErr(""); }
    catch { input.current?.select(); setErr(tr("请手动复制已选中的草稿")); }
  };
  const submit = async () => {
    const t = text.trim();
    if (busy || disabled) return;
    if (review) { reviewArea.current?.focus(); return; }
    if (!t) return;
    const instant = !!fingerprint && conv.source === "extension:larkx:larkx";
    const ticket = store.begin(JSON.stringify([quote?.id, t]), newOpKey, instant);
    if (!ticket) return;
    setErr("");
    const item = { key: ticket.key, text: t, quote: summary };
    if (instant) {
      showOutgoing(item);
      setSent(undefined);
      input.current?.focus();
    }
    let result;
    try {
      result = await api.send(conv.id, t, item.key, quote?.id, fingerprint);
    } catch (e) {
      const unknown = !(e instanceof ApiError) || [409, 504].includes(e.status);
      if (instant) showOutgoing({ ...item, error: unknown ? tr("结果未确认，请先核对飞书") : tr("发送失败") });
      if (fingerprint && e instanceof ApiError && [403, 502].includes(e.status)) retry?.();
      ticket.finish(e instanceof ApiError && e.status === 501 ? tr("该渠道暂不支持发送")
        : e instanceof ApiError && e.status === 409 ? tr("这条消息还在发送中，请稍候")
        : e instanceof ApiError && e.status === 504 ? e.message
        : `${unknown ? tr("结果未确认，请先核对") : tr("发送失败")}：${(e as Error).message}`, unknown);
      return;
    }
    if (instant) {
      if (result?.message_id) showOutgoing({ ...item, receipt: result.message_id });
      else dismiss(item.key);
    }
    ticket.finish();
    if (topic || !result?.message_id) setSent(topic ? "topic" : "chat");
    onSent();
  };

  return (
    <>
    {quote && review ? <div className="im-quote quote-review" ref={reviewArea} role="group" aria-label={review} tabIndex={-1}>
      <span role="status">{review} · {summary}</span>
      {loadQuote && <button className="btn btn-ghost" disabled={paging} onClick={loadQuote}>{paging ? tr("加载中…") : tr("加载更早消息")}</button>}
      <button className="btn btn-ghost" disabled={!confirm || !canSend || busy} onClick={confirm}>{tr("沿用引用")}</button>
      <button className="btn btn-ghost" disabled={busy} onClick={removeQuote}>{tr("去引用")}</button>
    </div> : quote && <div className="im-quote">
      <Reply size={14} /><button className="quote-target" title={tr("定位原消息")} onClick={() => jumpTo(quote.id)}>
        {topic ? tr("回复到话题") : tr("回复")} · {summary}</button>
      <button className="icon-btn" aria-label={tr("取消引用")} disabled={busy} onClick={removeQuote}><X size={14} /></button>
    </div>}
    {sent && <div role="status" className="im-quote"><Check size={14} />{sent === "topic" ? tr("已回复到话题") : tr("已发送，消息记录随同步更新")}</div>}
    {disabled && ["feishu", "qq", "discord", "telegram", "slack", "wecom", "dingtalk"].includes(conv.platform) && <div className="im-quote">
      {checking ? tr("正在检查此会话的发送权限…") : conv.platform === "feishu" ? blocked || tr("飞书消息只读，可复制草稿") : conv.platform === "dingtalk" ? tr("需启用 dingtalk.send 且会话回复地址仍有效，重启后需收到新消息") :
        <>{tr("需启用")} {conv.platform}{tr(".send 并连接渠道")}</>}
      {retry && !checking && <button className="btn btn-ghost btn-sm" onClick={retry}>{tr("重新检查")}</button>}
    </div>}
    <div className={`composer${fingerprint ? " chat-composer" : ""}${disabled && !draft ? " is-disabled" : ""}`} title={disabled && !checking ? blocked || tr("此会话当前只读") : undefined}>
      <textarea
        rows={1}
        value={text}
        ref={input} disabled={disabled && !draft && !checking} readOnly={busy && !fingerprint}
        placeholder={checking ? tr("输入回复…") : draft ? tr("起草回复，复制后在飞书发送") : disabled ? ["notification", "extension"].includes(conv.platform) ? tr("请在原应用中回复") : tr("请在{0}客户端回复", PLATFORM[conv.platform].label) : tr("回复 {0}{1}", conv.title, ["discord", "telegram", "wecom", "dingtalk"].includes(conv.platform) ? tr("（以机器人身份）") : tr("（Enter 发送，Shift+Enter 换行）"))}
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
      {(err || sendError) && <span role="alert" className="composer-err">{err || sendError}</span>}
      {checking ? <span className="composer-hint">{tr("检查中")}</span> : draft ? (
        <button className="btn btn-ghost" disabled={!text.trim()} onClick={copy}><Copy size={14} />{copied ? tr("已复制") : tr("复制草稿")}</button>
      ) : disabled ? (
        <span className="composer-hint"><ExternalLink size={13} /> {tr("只读")}</span>
      ) : (
        <button className="btn btn-primary" disabled={!text.trim() || busy || !!review} onClick={submit} aria-label={tr("发送")}>
          <SendHorizontal size={14} />
        </button>
      )}
    </div>
    </>
  );
}
