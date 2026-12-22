import { ListPlus, Check, Copy, Ellipsis, Reply, Smile, SmilePlus, Sparkles, TextQuote } from "lucide-react";
import { createPortal } from "react-dom";
import { clockTime } from "../lib/time";
import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { Contribute } from "./Knowledge";
import { feishuPreview } from "./FeishuContent";
import type { Message } from "../types";
import { api, req } from "../api";
import { emotionSymbol } from "../lib/feishuEmoji";
import "./FeishuReactions.css";

export type Emotions = { mine?: string[]; inline?: string[]; reactions?: Record<string, number> };
type Page = Record<string, Emotions>;

// Load separately from message history. Older plugins and offline accounts
// can still display a complete page without waiting for this optional tool.
export function useEmotions(id: string, latest: string | undefined, online: boolean) {
  const [values, set] = useState<Page>({});
  const changes = useRef(new Map<string, number>());
  const sequence = useRef(0);
  const react = async (mid: string, key: string, active: boolean, fingerprint: string) => {
    await api.react(id, mid, key, active, fingerprint);
    changes.current.set(mid, ++sequence.current);
    set(prev => {
      const current = prev[mid] ?? {};
      const mine = new Set(current.mine);
      const counts = { ...current.reactions };
      if (active && !mine.has(key)) {
        mine.add(key);
        counts[key] = (counts[key] ?? 0) + 1;
      } else if (!active && mine.delete(key) && --counts[key] <= 0) {
        delete counts[key];
      }
      return { ...prev, [mid]: { ...current, reactions: counts, mine: [...mine] } };
    });
  };
  const load = useCallback(async (before?: string, signal?: AbortSignal) => {
    if (!online) return;
    const path = "/api/conversations/" + encodeURIComponent(id) + "/emotions";
    try {
      const started = sequence.current;
      const result = await req<Page>(path + (before ? "?before_id=" + encodeURIComponent(before) : ""), { signal });
      for (const mid of Object.keys(result)) if ((changes.current.get(mid) ?? 0) > started) delete result[mid];
      if (!signal?.aborted) set(prev => ({ ...prev, ...result }));
    } catch { /* Keep the last successful rendering during a reconnect. */ }
  }, [id, online]);
  useEffect(() => {
    if (!latest || !online) return;
    const controller = new AbortController();
    const refresh = () => { if (!document.hidden) void load(undefined, controller.signal); };
    refresh();
    document.addEventListener("visibilitychange", refresh);
    const timer = setInterval(refresh, 60000);
    return () => {
      controller.abort();
      clearInterval(timer);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [latest, online, load]);
  return { values, load, react };
}

const choices = [
  ["THUMBSUP", "赞"], ["OK", "好的"], ["DONE", "完成"], ["HEART", "爱心"],
  ["SMILE", "微笑"], ["LAUGH", "大笑"], ["CLAP", "鼓掌"], ["PARTY", "庆祝"],
  ["SALUTE", "敬礼"], ["FISTBUMP", "碰拳"], ["FACEPALM", "捂脸"], ["SOB", "大哭"],
  ["COFFEE", "咖啡"], ["ROSE", "玫瑰"], ["CAKE", "蛋糕"], ["FIRE", "火焰"],
  ["HUG", "拥抱"], ["THANKS", "感谢"], ["WAVE", "挥手"], ["SURPRISED", "惊讶"],
  ["THINKING", "思考"], ["GLANCE", "看看"], ["MUSCLE", "加油"], ["JIAYI", "加一"],
];

const labels = new Map(choices.map(([key, label]) => [key, label]));
export function EmojiPicker({ insert, onPick, mine, disabled, keys }: {
  keys?: string[];
  insert?: boolean; onPick: (key: string) => void; mine?: string[]; disabled?: boolean;
}) {
  const [pos, open] = useState<{ left: number; top: number }>();
  const trigger = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const options = keys?.length ? keys : choices.map(([key]) => key);
  const label = insert ? "插入表情" : "添加表情回应";
  useEffect(() => {
    if (!pos) return;
    menu.current?.querySelector("button")?.focus({ preventScroll: true });
    const close = () => open(undefined);
    const outside = (e: Event) => {
      if (!menu.current?.contains(e.target as Node) && !trigger.current?.contains(e.target as Node)) close();
    };
    const escape = (e: KeyboardEvent) => {
      if (e.key === "Escape") { close(); trigger.current?.focus({ preventScroll: true }); }
    };
    const onScroll = (e: Event) => {
      if (e.target instanceof Node && !menu.current?.contains(e.target) && e.target.contains(trigger.current)) close();
    };
    document.addEventListener("pointerdown", outside);
    document.addEventListener("focusin", outside);
    document.addEventListener("keydown", escape);
    window.addEventListener("resize", close);
    window.addEventListener("scroll", onScroll, true);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("focusin", outside);
      document.removeEventListener("keydown", escape);
      window.removeEventListener("resize", close);
      window.removeEventListener("scroll", onScroll, true);
    };
  }, [pos]);
  return <>
    <button ref={trigger} type="button" aria-disabled={disabled || undefined} title={label} aria-label={label}
      aria-expanded={!!pos} className="icon-btn emoji-trigger" onClick={e => {
        if (disabled) return;
        const r = e.currentTarget.getBoundingClientRect();
        const menuW = Math.min(252, Math.max(160, window.innerWidth - 16));
        const menuH = Math.min(176, Math.max(120, window.innerHeight - 16));
        open(pos ? undefined : {
          left: Math.max(8, Math.min(r.left - 88, window.innerWidth - menuW)),
          top: Math.max(8, Math.min(r.top > menuH ? r.top - menuH + 2 : r.bottom + 6, window.innerHeight - menuH)),
        });
      }}>{insert ? <Smile size={18} /> : <SmilePlus size={16} />}</button>
    {pos && createPortal(<div className="emoji-menu" ref={menu} role="group" aria-label={label} style={pos}>
      {options.map(key => {
        const name = labels.get(key) || key;
        const active = mine?.includes(key);
        const title = (insert ? "插入" : active ? "取消回应" : "回应") + " · " + name;
        return <button key={key} type="button" aria-pressed={active} aria-label={title} title={title}
          onClick={() => {
            open(undefined);
            onPick(insert ? emotionSymbol(key) : key);
            if (!insert) requestAnimationFrame(() => trigger.current?.focus({ preventScroll: true }));
          }}>
          {emotionSymbol(key)}
        </button>;
      })}
    </div>, document.body)}
  </>;
}

function positionMenu(dock: HTMLElement) {
  const body = dock.closest(".thread-body");
  if (!body) return;
  const bounds = body.getBoundingClientRect();
  const rect = dock.getBoundingClientRect();
  dock.classList.toggle("open-down", rect.top - bounds.top < bounds.bottom - rect.bottom);
}

export function FeishuReactions({ onCollect, children, message, value, keys, onReact, onReply, onAgent }: {
  children: ReactNode;
  onCollect: () => void; message: Message; keys?: string[]; onReply?: () => void; onAgent?: (prompt: string) => void;
  value?: Emotions; onReact?: (key: string, active: boolean) => Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const [error, setError] = useState("");
  const [failedKey, setFailedKey] = useState<string>();
  const mine = value?.mine ?? [];
  const toggle = async (key: string) => {
    if (!onReact || busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setError("");
    setFailedKey(undefined);
    try { await onReact(key, !mine.includes(key)); }
    catch (e) {
      setError((e as Error).message || "回应失败，请刷新核对");
      setFailedKey(key);
    }
    finally { busyRef.current = false; setBusy(false); }
  };
  const entries = Object.entries(value?.reactions ?? {});
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 1600);
    return () => clearTimeout(timer);
  }, [copied]);
  const menu = useRef<HTMLDetailsElement>(null);
  const text = feishuPreview(message.text);
  const copy = async () => {
    try { await navigator.clipboard.writeText(text); setCopied(true); setError(""); }
    catch { setError("无法访问剪贴板，请选中消息手动复制"); }
  };
  const quick = keys?.length ? keys.slice(0, 4) : ["THUMBSUP", "OK", "DONE", "HEART"];
  return <>
    <div className="chat-line">
      {children}
      <div className="chat-side">
        <div className="chat-dock" onFocus={e => positionMenu(e.currentTarget)} onMouseEnter={e => positionMenu(e.currentTarget)}>
          <button className="chat-touch icon-btn" aria-label="显示消息操作"
            onClick={e => e.currentTarget.parentElement?.querySelector<HTMLElement>(".chat-tools")?.focus({ preventScroll: true })}>
            <Ellipsis size={18} />
          </button>
          <div className="chat-strip">
            <div className="chat-tools" tabIndex={-1} role="group" aria-label="消息操作">
              {onReact && <>
                {quick.map(key => <button type="button" className="quick-react" key={key} aria-pressed={mine.includes(key)}
                  title={(mine.includes(key) ? "取消回应 · " : "回应 · ") + (labels.get(key) || key)}
                  aria-disabled={busy || undefined} onClick={() => { if (!busyRef.current) void toggle(key); }}>{emotionSymbol(key)}</button>)}
                <EmojiPicker onPick={toggle} mine={mine} keys={keys} disabled={busy} />
              </>}
              {onReply && <button className="im-reply im-reply-topic" aria-label="回复到话题" title="回复到话题" onClick={onReply}><Reply size={16} /></button>}
              {text && <button type="button" aria-label={copied ? "已复制" : "复制消息"} title={copied ? "已复制" : "复制消息"} onClick={copy}>
                {copied ? <Check size={16} /> : <Copy size={15} />}</button>}
              <details ref={menu} onBlur={e => {
                if (!e.currentTarget.contains(e.relatedTarget as Node)) e.currentTarget.open = false;
              }} onKeyDown={e => { if (e.key === "Escape") { e.currentTarget.open = false; e.currentTarget.querySelector("summary")?.focus(); } }}>
                <summary aria-label="更多操作" title="更多操作"><Ellipsis size={17} /></summary>
                <div className="chat-more" onClick={() => { if (menu.current) menu.current.open = false; }}>
                  <button onClick={onCollect}><ListPlus size={15}/>加入待办</button>
                  {text && <Contribute text={text} source={("消息 · " + message.sender_name + " · " + message.id).slice(0, 300)} />}
                  {onAgent && <>
                    {text && <button onClick={() => onAgent("结合会话上下文，为下面这条消息拟一条简短回复。只给出草稿，不发送。\n\n" + text.slice(0, 2000))}><Sparkles size={15} />起草回复</button>}
                    <button onClick={() => onAgent("总结这段会话的主要结论和待办事项，标明尚未确认的问题。")}><TextQuote size={15} />总结会话</button>
                  </>}
                </div>
              </details>
            </div>
            <time className="msg-time" dateTime={message.sent_at}>{clockTime(message.sent_at)}</time>
          </div>
        </div>
      </div>
    </div>
    {!!entries.length && <div className="feishu-reactions" aria-label="表情回应" aria-busy={busy}>
    {entries.map(([key, n]) => {
      const text = emotionSymbol(key) + " " + n;
      if (!onReact) return <span key={key} title={key}>{text}</span>;
      const active = mine.includes(key);
      const label = (active ? "取消回应" : "回应") + " · " + key;
      return <button key={key} type="button" className="reaction-chip" title={label} aria-label={label + " " + n}
        aria-pressed={active} aria-disabled={busy || undefined} onClick={() => { if (!busyRef.current) void toggle(key); }}>{text}</button>;
    })}
    </div>}
    {error && <div role="alert" className="reaction-error composer-err">
      <span>{error}</span>
      {failedKey && onReact && <button type="button" className="btn btn-quiet btn-sm" aria-disabled={busy || undefined}
        onClick={() => { if (!busyRef.current) void toggle(failedKey); }}>重试</button>}
    </div>}
  </>;
}
