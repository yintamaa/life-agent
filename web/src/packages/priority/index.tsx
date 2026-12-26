import { tr, locale, isEnglish } from "@life-agent/language/locale";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { handoffCounts, handoffLabel, mayDelegate, type Handoff } from "./handoff";
export { handoffCounts, handoffLabel, mayDelegate, reference, sameItem, type Handoff, type ItemRef } from "./handoff";
import "./priority.css";

type State = "open" | "waiting" | "later" | "done" | "ignored";
export type Item = {
  id: string; revision: number; state: State; wake: number;
  title: string; reason: string; rank: number; due: number;
  chat: string; conversation: string; sender: string; sent: number; text: string;
  day?: string; source?: string; personal?: boolean; automatic?: boolean; todo_id?: string;
  advice?: string; acceptance?: string;
  handoff?: Handoff;
};
export type Reminder = { today: string; next_day: number; attention_at?: number; summary: { late: number; urgent: number; today: number; undated: number } };
export type Brief = { items: Item[]; ai: boolean; today?: string; now?: number; auto_todo?: boolean; editable?: boolean; summary?: Reminder["summary"] };
export type Action = { id: string; revision: number; state: State; personal?: Item };
type Props = {
  onCollect?: (item: Item) => Promise<string>;
  onPersonal?: (id: string) => void;
  setCapture?: (enabled: boolean) => Promise<void>;
  initial?: Brief;
  compact: boolean; version: number; sync: string;
  load: () => Promise<Brief>; change: (action: Action) => Promise<void>;
  home?: boolean; onExpand?: () => void; onChat: (id: string) => void;
  settings?: ReactNode; onDelegate?: (item: Item) => void;
  receiptHref?: (handoff: Handoff) => string;
  onBrief?: (brief: Brief) => void;
};
const labels = { open: "待处理", later: "稍后", waiting: "等回复", done: "已处理", ignored: "已忽略" };
function time(at: number) {
  return new Date(at).toLocaleString(locale(), { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit", hour12: false });
}

function timing(item: Item, brief?: Brief) {
  const now = brief?.now ?? Date.now();
  if (item.due > 0 ? item.due <= now : item.day && brief?.today && item.day < brief.today) return tr("已逾期");
  if (item.due > 0 && item.due <= now + 7200000) return tr("两小时内截止");
  if (item.rank < 2) return tr("紧急");
  if (item.day && item.day === brief?.today) return tr("今天截止");
  return "";
}

function summaryText({ late, urgent, today }: Reminder["summary"]) {
  return [late && tr("{0} 件逾期", late), urgent && tr("{0} 件紧急", urgent), today && tr("{0} 件今天截止", today)].filter(Boolean).join(isEnglish() ? ", " : "，");
}

export function dailySummary(brief?: Brief) {
  if (!brief) return "";
  const open = brief.items.filter(item => item.state === "open");
  const counts = brief.summary && summaryText(brief.summary);
  if (counts) return counts;
  if (!open.length) return "";
  const { preparing, ready } = handoffCounts(open);
  if (ready) return tr("小刺已备好 {0} 份答复", ready);
  if (preparing === open.length) return tr("小刺正在准备 {0} 件事", preparing);
  if (preparing) return tr("{0} 件待跟进，{1} 件小刺在办", open.length - preparing, preparing);
  if (open.every(item => item.day && brief.today && item.day > brief.today)) return tr("接下来有 {0} 件安排", open.length);
  return tr("有 {0} 件事待跟进", open.length);
}

export function reminderText({ summary }: Reminder) {
  return summaryText(summary) || (summary.undated ? tr("{0} 件事待跟进", summary.undated) : "");
}

export function reminderSeen(saved: string, day: string, attentionAt?: number) {
  if (saved === day) return true;
  const [date, at] = saved.split("@");
  return attentionAt !== undefined && date === day && Number(at) >= attentionAt;
}

export function draftGoal(advice?: string) {
  if (advice === "decide") return tr("列出可选方案、风险和还缺的信息，留给我决定。");
  if (advice === "prepare") return tr("先写一版初稿，标出还需要我补充的内容。");
  return tr("给我下一步建议和一份回复草稿。");
}

export function prepareDraft(title: string, advice?: string, request = draftGoal(advice)) {
  return request.trim() + "\n\n" + tr("参考内容") + "\n" + JSON.stringify(title.trim());
}

// Render reviewed excerpts as text, even when they contain links or Markdown.
export function DraftText({ text }: { text: string }) {
  const tail = /\n\n(?:参考内容|Reference)\n(".*")$/s.exec(text);
  if (tail) {
    try {
      const quote = JSON.parse(tail[1]);
      if (typeof quote === "string") return <div className="priority-request">
        {text.slice(0, tail.index)}<blockquote>{quote}</blockquote>
      </div>;
    } catch { /* Other clients can submit plain text with no quoted section. */ }
  }
  return <div className="priority-request">{text}</div>;
}

export function DailyReminder({ load, seen, dismiss, open }: {
  load: () => Promise<Reminder>; seen: (day: string, attentionAt?: number) => boolean; dismiss: (day: string) => void; open: () => void;
}) {
  const [reminder, setReminder] = useState<Reminder>();
  useEffect(() => {
    let live = true;
    let loading = false;
    let previous: Reminder | undefined;
    const update = async () => {
      if (loading || document.hidden) return;
      if (previous && seen(previous.today) && Date.now() < previous.next_day) {
        setReminder(undefined);
        return;
      }
      loading = true;
      try {
        const data = await load();
        previous = data;
        if (live) setReminder(data.summary && !seen(data.today, data.attention_at ?? 0) ? data : undefined);
      } catch {
        if (live) setReminder(undefined);
      } finally { loading = false; }
    };
    void update();
    const timer = setInterval(update, 60000);
    document.addEventListener("visibilitychange", update);
    return () => { live = false; clearInterval(timer); document.removeEventListener("visibilitychange", update); };
  }, [load, seen]);
  if (!reminder || !reminderText(reminder)) return null;
  return <aside className="priority-reminder" aria-label={tr("每日提醒")}>
    <button onClick={open}>{tr("今天 ·")} {reminderText(reminder)} <span>{tr("查看 ›")}</span></button>
    <button onClick={() => { dismiss(reminder.today); setReminder(undefined); }}>{tr("今天不再提示")}</button>
  </aside>;
}

export function PriorityBrief({ onCollect, onPersonal, setCapture, compact, home, version, sync, load, change, onExpand, onChat, initial, settings, onDelegate, onBrief, receiptHref }: Props) {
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
  const pending = !!brief?.items.some(item => item.handoff && ["working", "queued", "approval"].includes(item.handoff.state));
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
    const update = () => { if (!document.hidden) void fetchBrief(); };
    const timer = setInterval(update, pending ? 5000 : 30000);
    document.addEventListener("visibilitychange", update);
    return () => { live = false; clearInterval(timer); document.removeEventListener("visibilitychange", update); };
  }, [load, version, refresh, onBrief, pending]);
  const act = async (action: Action, previous?: State) => {
    if (busy) return;
    setBusy(true); setError(""); setNotice(""); setUndo(undefined);
    try {
      await change(action);
      sequence.current++;
      setNotice(action.state === "later" ? tr("一小时后回到待处理") : action.personal && action.state === "done" ? tr("已移至待办的「已完成」") : tr("已移至「{0}」", tr(labels[action.state])));
      if (previous === "open") setUndo({ ...action, revision: action.revision + 1, state: "open" });
      heading.current?.focus({ preventScroll: true });
    } catch (reason) { setError((reason as Error).message); }
    finally { setRefresh(value => value + 1); setBusy(false); }
  };
  const items = brief?.items ?? [];
  const open = items.filter(item => item.state === "open");
  const urgent = open.filter(item => item.rank < 2).length;
  if (compact) return open.length > 0 ? <button className="priority-link" onClick={onExpand}>
    <b>{urgent ? tr("{0} 件优先", urgent) : tr("{0} 件待办", open.length)}</b><span>{open[0].title}</span><span>›</span>
  </button> : null;
  const current = items.filter(item => item.state === group);
  const hasGroups = items.length > open.length || group !== "open";
  const capture = home && setCapture && brief?.auto_todo !== undefined;
  const method = brief ? brief.ai ? tr("飞书 AI 已开启，失败时用规则") : tr("本地规则 · 飞书 AI 未开启") : failed ? tr("状态未知") : tr("读取中");
  return <section className={`priority${home ? " priority-home" : ""}`} aria-label={tr("今日重点")}>
    <header><h3 ref={heading} tabIndex={-1}>{tr("今日重点")}</h3>
      {urgent > 0 && !home && <strong>{urgent} {tr("件优先")}</strong>}
      {home && brief && <span className="priority-total">{open.length ? tr("{0} 件待跟进", open.length) : tr("暂无待跟进")}</span>}
      {settings}
    </header>
    {capture && <details className="priority-setting">
      <summary>{tr("聊天自动转待办 ·")} {brief.auto_todo ? tr("已开启") : tr("已关闭")}</summary>
      <div className="priority-meta">{method}</div>
      <p>{tr("新的私聊请求、群里提到你的请求和你的承诺可自动加入个人待办。关闭后保留已有待办，新的建议仍在今日重点。不会代发消息或派活。")}</p>
      {brief.editable ? <label><input type="checkbox" checked={brief.auto_todo} disabled={busy} onChange={async event => {
        const enabled = event.target.checked;
        setBusy(true); setNotice(""); setError(""); setUndo(undefined);
        try {
          await setCapture(enabled);
          setNotice(enabled ? tr("已开启，后续新事项会自动加入待办") : tr("已关闭，已有待办保留"));
        } catch (reason) { setError((reason as Error).message); }
        finally { setRefresh(value => value + 1); setBusy(false); }
      }}/> {tr("自动加入个人待办")}</label> : <p>{tr("请在工作台所在电脑或有管理权限的手机上修改。")}</p>}
    </details>}
    <div className="priority-meta">{!capture && method + " · "}{sync}</div>
    {!home && brief && !brief.ai && <div className="priority-meta">{tr("可在「分拣」开启 AI 识别更多请求")}</div>}
    {failed && <div role="alert">{tr("刷新失败，")}{brief ? tr("显示上次结果") : tr("请重试")} <button onClick={() => setRefresh(value => value + 1)}>{tr("重试")}</button></div>}
    {brief && (!home || hasGroups) && <div className="priority-switch">
      {(Object.keys(labels) as State[]).map(key => {
        const count = items.filter(item => item.state === key).length;
        return (count > 0 || key === "open" || group === key) && <button key={key} aria-pressed={key === group}
          onClick={() => { setGroup(key); setMore(false); }}>{tr(labels[key])} {count}</button>;
      })}
    </div>}
    {error && <div role="alert">{error}</div>}
    {notice && <div role="status">{notice} {undo && <button disabled={busy} onClick={() => void act(undo)}>{tr("撤销")}</button>}</div>}
    {brief && current.length === 0 && !failed && (!home || group !== "open") && <p>{group === "open" ? tr("暂未发现需要优先处理的事项。") : tr("这一栏已清空")}</p>}
    {(group === "done" || group === "ignored") && <small>{tr("仅显示最近 7 天的聊天事项")}</small>}
    {(more ? current : current.slice(0, 3)).map((item, index) => <article key={`${item.personal ? "personal" : "chat"}:${item.id}`}>
      {home && <span className="priority-order" aria-hidden>{index + 1}</span>}
      <div className="priority-meta">
        {group === "open" && timing(item, brief) && <b className={item.rank < 2 ? "urgent" : ""}>{timing(item, brief)}</b>}
        {group === "open" && item.advice === "decide" && <b>{tr("需要你决定")}</b>}
        {group === "open" && item.advice === "prepare" && mayDelegate(item) && <b>{tr("可先准备初稿")}</b>}
        <span>{item.reason}</span>
        {home && item.chat && <span className="priority-origin">{[item.sender, item.chat].filter(Boolean).join(" · ")}</span>}
        {group === "later" ? <span>{time(item.wake)} {tr("提醒")}</span> : item.due > 0 ?
          <span>{tr("{0} 前", time(item.due))}</span> : item.day && (group !== "open" || timing(item, brief) !== tr("今天截止")) && <span>{tr("{0} 截止", item.day)}</span>}
      </div>
      {item.personal ? <button className="priority-title" onClick={() => onPersonal?.(item.id)}>{item.title}</button> :
      <details><summary>{item.title}</summary>
        <blockquote>{item.text}</blockquote>
        {item.acceptance && <blockquote>{tr("我的回复 ·")} {item.acceptance}</blockquote>}
        <small>{item.sender} · {time(item.sent)}</small>
        <button onClick={() => onChat(item.conversation)}>{tr("打开会话")}</button>
        {group === "open" && <button disabled={busy} onClick={() => void act({ id: item.id, revision: item.revision, state: "ignored" }, item.state)}>{tr("忽略这条建议")}</button>}
      </details>}
      <footer>{!home && <span title={item.chat}>{item.chat}</span>}
        {item.handoff && receiptHref && <a className="priority-handoff" href={receiptHref(item.handoff)}>
          {handoffLabel(item.handoff, item.revision)}
        </a>}
        {item.todo_id && !item.personal && (onPersonal ? <button onClick={() => onPersonal(item.todo_id!)}>{item.automatic ? tr("已自动加入待办") : tr("查看待办")}</button> : <small>{tr("已加入待办")}</small>)}
        {!item.todo_id && group === "open" && onCollect && <button disabled={busy} onClick={async () => {
          setBusy(true); setError(""); setNotice(""); setUndo(undefined);
          try { setNotice(await onCollect(item)); }
          catch (e) { setError((e as Error).message); }
          finally { setRefresh(value => value + 1); setBusy(false); }
        }}>{tr("加入待办")}</button>}
        {onDelegate && mayDelegate(item) && <button disabled={busy} onClick={() => onDelegate(item)}>
          {item.advice === "decide" ? tr("让小刺列选项") : item.advice === "prepare" ? tr("让小刺起草") : tr("交给小刺")}
        </button>}
        {(item.personal ? ["done"] as const : group === "open" ? ["later", "waiting", "done"] as const : ["open"] as const).map(state =>
          <button key={state} disabled={busy} onClick={() => void act({ id: item.id, revision: item.revision, state, personal: item.personal ? item : undefined }, item.state)}>
            {state === "open" ? tr("恢复") : state === "later" ? tr("稍后 1 小时") : state === "done" && (item.automatic || item.personal) ? tr("完成") : tr(labels[state])}
          </button>)}
      </footer>
    </article>)}
    {current.length > 3 && <button className="priority-more" aria-expanded={more} onClick={() => setMore(!more)}>{more ? tr("收起") : tr("查看全部 {0} 件", current.length)}</button>}
    {!home && <div className="priority-caption">{tr("需要看的会话")}</div>}
  </section>;
}
