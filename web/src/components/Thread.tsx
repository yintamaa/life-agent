import { MessageRules } from "./MessageRules";
import { Workflow, Bot, Check, ExternalLink, FileText, Image as ImageIcon, Link2, Mic, Reply, SendHorizontal, Video, X } from "lucide-react";
import { Fragment, useEffect, useRef, useState } from "react";
import { api, ApiError, newOpKey } from "../api";
import { PLATFORM } from "../platform";
import { clockTime, dayLabel, sameDay } from "../lib/time";
import type { Conversation, Message } from "../types";

const TYPE_ICON: Partial<Record<Message["type"], typeof FileText>> = {
  image: ImageIcon, file: FileText, voice: Mic, video: Video, link: Link2,
};

export function Thread({ conv, pending = 0, version, onDone, onSent, agentReady = false, onHandoff }: {
  conv: Conversation;
  pending?: number;
  version: number;
  onDone: (c: Conversation, seenAt?: string) => void;
  onSent: () => void;
  agentReady?: boolean;
  onHandoff?: (c: Conversation) => void;
}) {
  const [rulesOpen, setRulesOpen] = useState(false);
  const [quote, setQuote] = useState<Message>();
  const [sending, setSending] = useState(false);
  const interactive = ["feishu", "qq", "discord", "telegram", "slack"].includes(conv.platform);
  const [msgs, setMsgs] = useState<Message[]>([]);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState("");
  const scroller = useRef<HTMLDivElement>(null);
  const lastConv = useRef<string>("");

  useEffect(() => {
    let live = true;
    const switched = lastConv.current !== conv.id;
    lastConv.current = conv.id;
    if (switched) { setLoading(true); setMsgs([]); }
    api.messages(conv.id)
      .then((m) => { if (live) { setMsgs(m); setErr(""); } })
      .catch((e) => live && setErr(String(e.message ?? e)))
      .finally(() => live && setLoading(false));
    return () => { live = false; };
  }, [conv.id, version]);

  useEffect(() => {
    const el = scroller.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [msgs]);

  const isGroup = conv.kind === "group";
  const p = PLATFORM[conv.platform];

  return (
    <section className="thread" aria-label={conv.title}>
      <header className="thread-head">
        <div className="thread-title">
          <span className="thread-name">{conv.title}</span>
          <span className="thread-meta">
            <span className="thread-chip" style={{ color: p.color }}>{p.label}</span>
            {conv.platform === "notification" ? "通知摘要 · 只读" : conv.kind === "group" ? "群聊" : conv.kind === "p2p" ? "私聊" : "邮件"}
            {conv.platform !== "notification" && conv.source.includes(":") ? ` · ${conv.source.split(":")[1]}` : ""}
          </span>
        </div>
        <div className="thread-actions">
          {onHandoff && <button className="btn btn-ghost" title="消息规则" aria-label="消息规则" onClick={() => setRulesOpen(true)}>
            <Workflow size={14} /><span className="btn-label">消息规则</span>
          </button>}
          {onHandoff && (
            <button className="btn btn-ghost btn-agent" onClick={() => onHandoff(conv)} disabled={!agentReady}
              title={agentReady ? "带着这个会话的上下文，把事情交给 Agent" : "没有在线的 Agent 节点（config.yaml 里配置 node）"}>
              <Bot size={14} /> <span className="btn-label">交给 Agent</span>
            </button>
          )}
          {conv.needs_attention && (
            <button className="btn btn-ghost" onClick={() => onDone(conv, msgs.length ? msgs[msgs.length - 1].sent_at : conv.last_message_at)} title="从“需要看”中移除">
              <Check size={14} /> 标记已处理
            </button>
          )}
        </div>
      </header>

      {pending > 0 && <a className="thread-review" href={`#/agents?tab=runs&conversation=${encodeURIComponent(conv.id)}`}>
        <Workflow size={14} />此会话有 {pending} 项工作流待确认<span>查看记录 →</span>
      </a>}
      <div className="thread-body" ref={scroller}>
        {loading && <div className="thread-empty">加载中…</div>}
        {!loading && err && <div className="thread-empty error">加载失败：{err}</div>}
        {!loading && !err && msgs.length === 0 && <div className="thread-empty">暂无消息</div>}
        {msgs.map((m, i) => {
          const prev = msgs[i - 1];
          const newDay = !prev || !sameDay(prev.sent_at, m.sent_at);
          const grouped = !newDay && prev && prev.sender_id === m.sender_id && prev.is_self === m.is_self &&
            new Date(m.sent_at).getTime() - new Date(prev.sent_at).getTime() < 5 * 60_000;
          return (
            <Fragment key={m.id}>
              {newDay && <div className="day-sep"><span>{dayLabel(m.sent_at)}</span></div>}
              <MessageRow m={m} images={interactive ? imageCount(m, conv.platform) : 0}
                onReply={interactive && conv.can_send && !sending ? () => setQuote(m) : undefined} showName={isGroup && !m.is_self && !grouped} compact={!!grouped} />
            </Fragment>
          );
        })}
      </div>

      {rulesOpen && <MessageRules conv={conv} close={() => setRulesOpen(false)} />}
      <Composer conv={conv} quote={quote} clearQuote={() => setQuote(undefined)} busy={sending} setBusy={setSending} onSent={() => { onSent(); api.messages(conv.id).then(setMsgs).catch(() => {}); }} />
    </section>
  );
}

function imageCount(m: Message, platform: string) {
  if (m.image_count) return m.image_count;
  if (m.type === "image" && m.text !== "[表情]") return 1;
  return platform === "discord" && m.type === "file" && /\.(png|jpe?g|webp|gif)$/im.test(m.text) ? 1 : 0;
}

function Preview({ m, index }: { m: Message; index: number }) {
  const [failed, setFailed] = useState(false);
  const [attempt, retry] = useState(0);
  const dialog = useRef<HTMLDialogElement>(null);
  const url = `/api/conversations/${encodeURIComponent(m.conversation_id)}/messages/${encodeURIComponent(m.id)}/images/${index}?v=${attempt}`;
  if (failed) return <button className="btn btn-ghost" onClick={() => { retry(attempt + 1); setFailed(false); }}>图片加载失败 · 重试</button>;
  return (
    <div className="im-photo">
      <button type="button" aria-label="查看大图" onClick={() => dialog.current?.showModal()}>
        <img loading="lazy" src={url} alt="消息图片" onError={() => setFailed(true)} />
      </button>
      <dialog ref={dialog} onClick={() => dialog.current?.close()} aria-label="查看大图">
        <button className="icon-btn" aria-label="关闭大图"><X size={20} /></button>
        <img loading="lazy" src={url} alt="消息大图" />
      </dialog>
    </div>
  );
}

function MessageRow({ m, showName, compact, images, onReply }: { images: number; onReply?: () => void; m: Message; showName: boolean; compact: boolean }) {
  if (m.type === "system") return <div className="msg-system">{m.text}</div>;
  const Icon = TYPE_ICON[m.type];
  return (
    <div className={`msg${m.is_self ? " is-self" : ""}${compact ? " is-compact" : ""}`}>
      <div className="msg-col">
        {showName && <div className="msg-name">{m.sender_name}</div>}
        <div className={`bubble type-${m.type}${m.mentions_me ? " is-mention" : ""}`}>
          {m.subject && <div className="bubble-subject">{m.subject}</div>}
          {!images && Icon && <Icon size={14} className="bubble-icon" />}
          {(!images || m.text !== "[图片]") && <span className="bubble-text">{m.text}</span>}
          {Array.from({ length: images }, (_, i) => <Preview key={i} m={m} index={i} />)}
        </div>
      </div>
      {onReply && <button className="icon-btn im-reply" aria-label="引用回复" title="引用回复" onClick={onReply}><Reply size={15} /></button>}
      <time className="msg-time" dateTime={m.sent_at}>{clockTime(m.sent_at)}</time>
    </div>
  );
}

function Composer({ conv, onSent, quote, clearQuote, busy, setBusy }: {
  conv: Conversation; onSent: () => void; quote?: Message; clearQuote: () => void;
  busy: boolean; setBusy: (busy: boolean) => void;
}) {
  const [text, setText] = useState("");
  const input = useRef<HTMLTextAreaElement>(null);
  const [sent, setSent] = useState(false);
  useEffect(() => {
    if (!sent) return;
    const timer = setTimeout(() => setSent(false), 4000);
    return () => clearTimeout(timer);
  }, [sent]);
  useEffect(() => { if (quote) { input.current?.focus(); setSent(false); } }, [quote]);
  const [err, setErr] = useState("");
  // One idempotency key per message the user means to send. It survives a
  // network-level retry (no response → maybe sent), so the hub dedupes it.
  const opKey = useRef<{ key: string; text: string } | null>(null);
  useEffect(() => { setText(""); setErr(""); opKey.current = null; }, [conv.id]);

  const disabled = !conv.can_send;
  const submit = async () => {
    const t = text.trim();
    if (!t || busy || disabled) return;
    setBusy(true); setErr("");
    const signature = JSON.stringify([quote?.id, t]);
    if (opKey.current?.text !== signature) opKey.current = { key: newOpKey(), text: signature };
    try {
      await api.send(conv.id, t, opKey.current.key, quote?.id);
      clearQuote();
      setSent(true);
      setText("");
      opKey.current = null;
      onSent();
    } catch (e) {
      // The hub answered: the outcome is final for this key, so a manual
      // retry gets a new one. Network failures keep the key (may have sent).
      if (e instanceof ApiError && e.status !== 409) opKey.current = null;
      setErr(e instanceof ApiError && e.status === 501 ? "该渠道暂不支持发送"
        : e instanceof ApiError && e.status === 409 ? "这条消息还在发送中，请稍候"
        : `发送失败：${(e as Error).message}`);
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
    {quote && <div className="im-quote">
      <Reply size={14} /><span>回复 {quote.is_self ? "自己" : quote.sender_name || "对方"} · {quote.text || "[图片]"}</span>
      <button className="icon-btn" aria-label="取消引用" disabled={busy} onClick={clearQuote}><X size={14} /></button>
    </div>}
    {sent && <div role="status" className="im-quote"><Check size={14} /> 已发送，消息记录随同步更新</div>}
    {disabled && ["feishu", "qq", "discord", "telegram", "slack", "wecom", "dingtalk"].includes(conv.platform) && <div className="im-quote">
      {conv.platform === "dingtalk" ? "需启用 dingtalk.send 且会话回复地址仍有效，重启后需收到新消息" :
        <>需启用 {conv.platform}.send 并连接渠道{conv.platform === "feishu" && "，需授权 im:message 和 im:message.send_as_user"}</>}
    </div>}
    <div className={`composer${disabled ? " is-disabled" : ""}`} title={disabled ? "该渠道暂不支持发送" : undefined}>
      <textarea
        rows={1}
        value={text}
        ref={input} disabled={disabled || busy}
        placeholder={disabled ? conv.platform === "notification" ? "请在原应用中回复" : `请在${PLATFORM[conv.platform].label}客户端回复` : `回复 ${conv.title}${["discord", "telegram", "wecom", "dingtalk"].includes(conv.platform) ? "（以机器人身份）" : "（Enter 发送，Shift+Enter 换行）"}`}
        onChange={(e) => { setText(e.target.value); setSent(false); }}
        onKeyDown={(e) => {
          if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); submit(); }
        }}
      />
      {err && <span className="composer-err">{err}</span>}
      {disabled ? (
        <span className="composer-hint"><ExternalLink size={13} /> 只读</span>
      ) : (
        <button className="btn btn-primary" disabled={!text.trim() || busy} onClick={submit} aria-label="发送">
          <SendHorizontal size={14} />
        </button>
      )}
    </div>
    </>
  );
}
