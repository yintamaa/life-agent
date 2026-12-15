import { Smile, SmilePlus } from "lucide-react";
import { createPortal } from "react-dom";
import { useCallback, useEffect, useRef, useState } from "react";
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
  ["THINKING", "思考"], ["GLANCE", "看看"], ["MUSCLE", "加油"], ["JIAYI", "加一"],
];

export function EmojiPicker({ insert, onPick, mine, disabled }: {
  insert?: boolean; onPick: (key: string) => void; mine?: string[]; disabled?: boolean;
}) {
  const [pos, open] = useState<{ left: number; top: number }>();
  const trigger = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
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
    document.addEventListener("pointerdown", outside);
    document.addEventListener("focusin", outside);
    document.addEventListener("keydown", escape);
    window.addEventListener("resize", close);
    window.addEventListener("scroll", outside, true);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("focusin", outside);
      document.removeEventListener("keydown", escape);
      window.removeEventListener("resize", close);
      window.removeEventListener("scroll", outside, true);
    };
  }, [pos]);
  return <>
    <button ref={trigger} type="button" disabled={disabled} title={label} aria-label={label}
      aria-expanded={!!pos} className="icon-btn emoji-trigger" onClick={e => {
        const r = e.currentTarget.getBoundingClientRect();
        open(pos ? undefined : {
          left: Math.max(8, Math.min(r.left - 68, window.innerWidth - 176)),
          top: Math.max(8, Math.min(r.top > 180 ? r.top - 174 : r.bottom + 6, window.innerHeight - 176)),
        });
      }}>{insert ? <Smile size={18} /> : <SmilePlus size={16} />}</button>
    {pos && createPortal(<div className="emoji-menu" ref={menu} role="group" aria-label={label} style={pos}>
      {choices.map(([key, name]) => {
        const active = mine?.includes(key);
        const title = (insert ? "插入" : active ? "取消回应" : "回应") + " · " + name;
        return <button key={key} type="button" aria-pressed={active} aria-label={title} title={title}
          onClick={() => { open(undefined); onPick(insert ? emotionSymbol(key) : key); }}>
          {emotionSymbol(key)}
        </button>;
      })}
    </div>, document.body)}
  </>;
}

export function FeishuReactions({ value, onReact }: {
  value?: Emotions; onReact?: (key: string, active: boolean) => Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const mine = value?.mine ?? [];
  const toggle = async (key: string) => {
    if (!onReact || busy) return;
    setBusy(true);
    setError("");
    try { await onReact(key, !mine.includes(key)); }
    catch (e) { setError((e as Error).message || "回应失败，请刷新核对"); }
    finally { setBusy(false); }
  };
  const entries = Object.entries(value?.reactions ?? {});
  if (!entries.length && !onReact) return null;
  return <div className="feishu-reactions" aria-label="表情回应" aria-busy={busy}>
    {entries.map(([key, n]) => {
      const text = emotionSymbol(key) + " " + n;
      if (!onReact) return <span key={key} title={key}>{text}</span>;
      const active = mine.includes(key);
      const label = (active ? "取消回应" : "回应") + " · " + key;
      return <button key={key} className="reaction-chip" title={label} aria-label={label + " " + n}
        aria-pressed={active} disabled={busy} onClick={() => toggle(key)}>{text}</button>;
    })}
    {onReact && <EmojiPicker onPick={toggle} mine={mine} disabled={busy} />}
    {error && <small role="alert" className="composer-err">{error}</small>}
  </div>;
}
