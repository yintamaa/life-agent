import { useEffect, useRef, useState, type ReactNode } from "react";
import "./priority.css";

type State = "open" | "waiting" | "later" | "done";
export type Item = {
  id: string; revision: number; state: State; wake: number;
  title: string; reason: string; rank: number; due: number;
  chat: string; conversation: string; sender: string; sent: number; text: string;
};
export type Brief = { items: Item[]; ai: boolean };
export type Action = { id: string; revision: number; state: State };
type Props = {
  onCollect?: (item: Item) => Promise<string>;
  initial?: Brief;
  compact: boolean; version: number; sync: string;
  load: () => Promise<Brief>; change: (action: Action) => Promise<void>;
  home?: boolean; onExpand?: () => void; onChat: (id: string) => void;
  settings?: ReactNode; onDelegate?: (item: Item) => void;
  onBrief?: (brief: Brief) => void;
};
const labels = { open: "待处理", later: "稍后", waiting: "等回复", done: "已处理" };
function time(at: number) {
  return new Date(at).toLocaleString("zh-CN", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit", hour12: false });
}

export function PriorityBrief({ onCollect, compact, home, version, sync, load, change, onExpand, onChat, initial, settings, onDelegate, onBrief }: Props) {
  const [brief, setBrief] = useState<Brief | undefined>(initial);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const [group, setGroup] = useState<State>("open");
  const [more, setMore] = useState(false);
  const [undo, setUndo] = useState<Action>();
  const heading = useRef<HTMLHeadingElement>(null);
  const sequence = useRef(0);
  useEffect(() => {
    let live = true;
    const fetchBrief = async () => {
      const token = ++sequence.current;
      try {
        const data = await load();
        if (live && token === sequence.current) { setBrief(data); setFailed(false); onBrief?.(data); }
      } catch { if (live && token === sequence.current) setFailed(true); }
    };
    void fetchBrief();
    const timer = setInterval(() => { if (!document.hidden) void fetchBrief(); }, 30000);
    return () => { live = false; clearInterval(timer); };
  }, [load, version, refresh, onBrief]);
  const act = async (action: Action, previous?: State) => {
    if (busy) return;
    setBusy(true); setError(""); setNotice(""); setUndo(undefined);
    try {
      await change(action);
      sequence.current++;
      setNotice(action.state === "later" ? "一小时后回到待处理" : `已移至「${labels[action.state]}」`);
      if (previous === "open") setUndo({ ...action, revision: action.revision + 1, state: "open" });
      heading.current?.focus({ preventScroll: true });
    } catch (reason) { setError((reason as Error).message); }
    finally { setRefresh(value => value + 1); setBusy(false); }
  };
  const items = brief?.items ?? [];
  const open = items.filter(item => item.state === "open");
  const urgent = open.filter(item => item.rank < 2).length;
  if (compact) return open.length > 0 ? <button className="priority-link" onClick={onExpand}>
    <b>{urgent ? `${urgent} 件优先` : `${open.length} 件待办`}</b><span>{open[0].title}</span><span>›</span>
  </button> : null;
  const current = items.filter(item => item.state === group);
  const hasGroups = items.length > open.length || group !== "open";
  return <section className={`priority${home ? " priority-home" : ""}`} aria-label="今日重点">
    <header><h3 ref={heading} tabIndex={-1}>今日重点</h3>
      {urgent > 0 && <strong>{urgent} 件优先</strong>}
      {settings}
    </header>
    <div className="priority-meta">飞书 · {brief ? brief.ai ? "AI 已开启，失败时用规则" : "本地规则 · AI 未开启" : failed ? "状态未知" : "读取中"} · {sync}</div>
    {!home && brief && !brief.ai && <div className="priority-meta">可在「分拣」开启 AI 识别更多请求</div>}
    {failed && <div role="alert">刷新失败，{brief ? "显示上次结果" : "请重试"} <button onClick={() => setRefresh(value => value + 1)}>重试</button></div>}
    {brief && (!home || hasGroups) && <div className="priority-switch">
      {(Object.keys(labels) as State[]).map(key => {
        const count = items.filter(item => item.state === key).length;
        return (count > 0 || key === "open" || group === key) && <button key={key} aria-pressed={key === group}
          onClick={() => { setGroup(key); setMore(false); }}>{labels[key]} {count}</button>;
      })}
    </div>}
    {error && <div role="alert">{error}</div>}
    {notice && <div role="status">{notice} {undo && <button disabled={busy} onClick={() => void act(undo)}>撤销</button>}</div>}
    {brief && current.length === 0 && !failed && <p>{group === "open" ? "已同步的消息中，暂未发现需要优先处理的事项。" : "这一栏已清空"}</p>}
    {group === "done" && <small>仅显示最近 7 天</small>}
    {(more ? current : current.slice(0, 3)).map((item, index) => <article key={item.id}>
      {home && <span className="priority-order" aria-hidden>{index + 1}</span>}
      <div className="priority-meta">
        <b className={item.rank < 2 && group === "open" ? "urgent" : ""}>{item.reason}</b>
        {home && <span className="priority-origin">{item.sender} · {item.chat}</span>}
        {group === "later" ? <span>{time(item.wake)} 提醒</span> : item.due > 0 &&
          <span>{item.due < Date.now() && group === "open" ? "已到期 · " : ""}{time(item.due)} 前</span>}
      </div>
      <details><summary>{item.title}</summary>
        <blockquote>{item.text}</blockquote>
        <small>{item.sender} · {time(item.sent)}</small>
        <button onClick={() => onChat(item.conversation)}>打开会话</button>
      </details>
      <footer>{!home && <span title={item.chat}>{item.chat}</span>}
        {group !== "done" && onCollect && <button disabled={busy} onClick={async () => {
          setBusy(true); setError(""); setNotice(""); setUndo(undefined);
          try { setNotice(await onCollect(item)); }
          catch (e) { setError((e as Error).message); }
          finally { setBusy(false); }
        }}>加入待办</button>}
        {group === "open" && onDelegate && <button disabled={busy} onClick={() => onDelegate(item)}>交给小刺</button>}
        {(group === "open" ? ["later", "waiting", "done"] as const : ["open"] as const).map(state =>
          <button key={state} disabled={busy} onClick={() => void act({ id: item.id, revision: item.revision, state }, item.state)}>
            {state === "open" ? "恢复" : state === "later" ? "稍后 1 小时" : labels[state]}
          </button>)}
      </footer>
    </article>)}
    {current.length > 3 && <button className="priority-more" aria-expanded={more} onClick={() => setMore(!more)}>{more ? "收起" : `查看全部 ${current.length} 件`}</button>}
    {!home && <div className="priority-caption">需要看的会话</div>}
  </section>;
}
