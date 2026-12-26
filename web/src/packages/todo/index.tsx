import { tr, locale } from "@life-agent/language/locale";
import { useEffect, useRef, useState } from "react";
import { ArrowUpRight, Bot, Check, Pencil, Plus } from "lucide-react";
import "./todo.css";

export type Entry = {
  id: string; revision: number; title: string; due: string; done: boolean;
  source?: string; conversation?: string; advice?: string;
  capture?: {
    id: string; revision: number; state: string; reason: string; text: string; due: number; urgent: boolean;
    manual?: boolean; acceptance?: string;
  };
  tasks: { id: string; title: string; status: string; href?: string }[];
};
export type Change = Omit<Entry, "tasks" | "capture" | "advice">;
type Props = {
  showTitle?: boolean;
  target?: string | null;
  setState?: (capture: NonNullable<Entry["capture"]>, state: "ignored" | "open") => Promise<void>;
  items: Entry[];
  save: (change: Change) => Promise<void>;
  newID: () => string;
  delegate: (item: Entry) => void;
  openChat: (id: string) => void;
  openTask: (id: string) => void;
  today: string;
};

function Editor({ item, busy, submit, cancel }: {
  item?: Entry; busy: boolean; submit: (title: string, due: string) => Promise<boolean>; cancel?: () => void;
}) {
  const [title, setTitle] = useState(item?.title ?? "");
  const [due, setDue] = useState(item?.due ?? "");
  return <form onSubmit={async event => {
    event.preventDefault();
    if (!busy && title.trim() && await submit(title.trim(), due)) { setTitle(""); setDue(""); }
  }}>
    <input type="text" autoFocus={!!item} disabled={busy} aria-label={item ? tr("编辑标题") : tr("新待办")}
      placeholder={tr("记一件要做的事…")} maxLength={500} value={title} onChange={e => setTitle(e.target.value)} />
    <label>{tr("截止")} <input type="date" disabled={busy} value={due} onChange={e => setDue(e.target.value)} /></label>
    {cancel && <button type="button" disabled={busy} onClick={cancel}>{tr("取消")}</button>}
    <button className="pt-submit" disabled={busy || !title.trim()}>{item ? tr("保存") : <><Plus size={16}/>{tr("添加")}</>}</button>
  </form>;
}

const tabs = { open: "待处理", done: "已完成", ignored: "已忽略" };
const group = (entry: Entry) => entry.capture?.state === "ignored" ? "ignored" : entry.done ? "done" : "open";
const overdue = (item: Entry, today: string) => !item.done && (item.capture?.due ? item.capture.due <= Date.now() : item.due < today);

export function Checklist({ showTitle = true, items, save, newID, delegate, openChat, openTask, today, target, setState }: Props) {
  const initial = items.find(item => item.id === target);
  const [tab, setTab] = useState<keyof typeof tabs>(initial ? group(initial) : "open");
  const targetRow = useRef<HTMLElement>(null);
  useEffect(() => { targetRow.current?.focus(); }, [target]);
  const done = tab === "done";
  const [editing, setEditing] = useState<Entry>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [draftID, setDraftID] = useState(newID);
  const commit = async (change: Change) => {
    setBusy(true); setError(""); setNotice("");
    try {
      await save(change);
      if (!change.revision) { setDraftID(newID()); setTab("open"); }
      else if (!editing) setNotice(change.done ? tr("已移至「已完成」，可在该栏恢复") : tr("已恢复到「待处理」"));
      setEditing(undefined);
      return true;
    } catch (e) { setError((e as Error).message); return false; }
    finally { setBusy(false); }
  };
  const move = async (capture: NonNullable<Entry["capture"]>, state: "ignored" | "open") => {
    if (!setState || busy) return;
    setBusy(true); setError(""); setNotice("");
    try {
      await setState(capture, state);
      setNotice(state === "ignored" ? tr("已从今日重点和待处理移出，可在「已忽略」恢复") : tr("已恢复到待处理和今日重点"));
    } catch (reason) { setError((reason as Error).message); }
    finally { setBusy(false); }
  };
  const visible = items.filter(item => item.id === editing?.id || group(item) === tab);
  const changed = editing && items.find(item => item.id === editing.id)?.revision !== editing.revision;
  return <section className="pt-list" aria-label={tr("个人待办")}>
    {showTitle && <h1>{tr("待办")}</h1>}
    <Editor busy={busy || !!editing} submit={(title, due) => commit({ id: draftID, revision: 0, title, due, done: false })}/>
    <nav>{(Object.keys(tabs) as (keyof typeof tabs)[]).map(value => {
      const count = items.filter(item => group(item) === value).length;
      return (value !== "ignored" || count > 0 || tab === value) && <button key={value} aria-pressed={tab === value} disabled={busy || !!editing}
        onClick={() => { setTab(value); setError(""); setNotice(""); }}>
        {tr(tabs[value])} <span>{count}</span>
      </button>;
    })}</nav>
    {error && <p role="alert">{error}</p>}
    {changed && <p role="alert">{tr("这条待办已在别处更新。草稿已保留，请复制需要的内容，取消后查看最新版本。")}</p>}
    {notice && <p role="status">{notice}</p>}
    {target && !initial && <p role="status">{tr("没有找到这条待办，请核对当前工作台。")}</p>}
    {!visible.length && <p>{done ? tr("完成的待办会保留在这里。") : tab === "ignored" ? tr("没有忽略的建议。") : tr("暂无待办。可以直接记录，也可以从消息中加入。")}</p>}
    {visible.map(item => editing?.id === item.id
      ? <Editor key={item.id} item={editing} busy={busy} cancel={() => { setEditing(undefined); setError(""); }}
          submit={(title, due) => commit({ ...editing, title, due })}/>
      : <article key={item.id} tabIndex={-1} ref={item.id === target ? targetRow : undefined}>
        {tab !== "ignored" && <button className="pt-check" role="checkbox" aria-checked={done} aria-label={item.title} disabled={busy || !!editing}
          onClick={() => void commit({ ...item, done: !done })}>{done && <Check size={15}/>}</button>}
        <div>
          <strong>{item.title}</strong>
          {item.capture && <details>
            <summary>{item.capture.manual ? tr("聊天手动加入") : tr("聊天自动加入")} · {item.capture.reason}
              {item.capture.state === "waiting" ? " " + tr("· 等回复") : item.capture.state === "later" ? " " + tr("· 稍后提醒") : ""}
            </summary>
            <blockquote>{item.capture.text}</blockquote>
            {item.capture.acceptance && <blockquote>{tr("我的回复 ·")} {item.capture.acceptance}</blockquote>}
          </details>}
          <footer>
            {item.capture?.urgent && !item.done && <span className="pt-late">{tr("紧急")}</span>}
            {!item.done && item.advice === "decide" && <b>{tr("需要你决定")}</b>}
            {!item.done && item.advice === "prepare" && <b>{tr("可先准备初稿")}</b>}
            {item.due && <time className={overdue(item, today) ? "pt-late" : ""}>
              {overdue(item, today) && tr("已逾期 ·") + " "}{item.due === today ? tr("今天") : item.due}
              {!!item.capture?.due && ` ${new Date(item.capture.due).toLocaleTimeString(locale(), { hour: "2-digit", minute: "2-digit", hour12: false })}`} {tr("截止")}
            </time>}
            {item.conversation && <button onClick={() => openChat(item.conversation!)}>{item.source || tr("来源会话")} <ArrowUpRight size={13}/></button>}
            {tab !== "ignored" && <button disabled={busy || !!editing} onClick={() => setEditing(item)}><Pencil size={13}/>{tr("编辑")}</button>}
            {!item.done && item.capture?.reason !== "对方已撤销" && <button disabled={busy || !!editing} onClick={() => delegate(item)}><Bot size={15}/>
              {item.advice === "decide" ? tr("让 Agent 列选项") : item.advice === "prepare" ? tr("让 Agent 起草") : tr("交给 Agent")}
            </button>}
            {item.capture && setState && !done && <button disabled={busy || !!editing}
              onClick={() => void move(item.capture!, tab === "ignored" ? "open" : "ignored")}>{tab === "ignored" ? tr("恢复") : tr("忽略")}</button>}
          </footer>
          {item.tasks.map(task => task.href ? <a className="pt-task" key={task.id} href={task.href}>
            {task.status} <ArrowUpRight size={14}/>
          </a> : <button className="pt-task" key={task.id} onClick={() => openTask(task.id)}>
            {task.status} · {task.title} <ArrowUpRight size={14}/>
          </button>)}
          {!!item.tasks.length && !item.done && <small>{tr("任务进度单独更新，办妥后请手动勾选。")}</small>}
        </div>
      </article>)}
  </section>;
}
