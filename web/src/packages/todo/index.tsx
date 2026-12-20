import { useState } from "react";
import { ArrowUpRight, Bot, Check, Pencil, Plus } from "lucide-react";
import "./todo.css";

export type Entry = {
  id: string; revision: number; title: string; due: string; done: boolean;
  source?: string; conversation?: string;
  tasks: { id: string; title: string; status: string }[];
};
export type Change = Omit<Entry, "tasks">;
type Props = {
  showTitle?: boolean;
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
    <input type="text" autoFocus={!!item} disabled={busy} aria-label={item ? "编辑标题" : "新待办"}
      placeholder="记一件要做的事…" maxLength={500} value={title} onChange={e => setTitle(e.target.value)} />
    <label>截止 <input type="date" disabled={busy} value={due} onChange={e => setDue(e.target.value)} /></label>
    {cancel && <button type="button" disabled={busy} onClick={cancel}>取消</button>}
    <button className="pt-submit" disabled={busy || !title.trim()}>{item ? "保存" : <><Plus size={16}/>添加</>}</button>
  </form>;
}

export function Checklist({ showTitle = true, items, save, newID, delegate, openChat, openTask, today }: Props) {
  const [done, setDone] = useState(false);
  const [editing, setEditing] = useState<Entry>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [draftID, setDraftID] = useState(newID);
  const commit = async (change: Change) => {
    setBusy(true); setError("");
    try {
      await save(change);
      if (!change.revision) { setDraftID(newID()); setDone(false); }
      setEditing(undefined);
      return true;
    } catch (e) { setError((e as Error).message); return false; }
    finally { setBusy(false); }
  };
  const visible = items.filter(item => item.done === done);
  return <section className="pt-list" aria-label="个人待办">
    {showTitle && <h1>待办</h1>}
    <Editor busy={busy || !!editing} submit={(title, due) => commit({ id: draftID, revision: 0, title, due, done: false })}/>
    <nav>{[false, true].map(value => <button key={String(value)} aria-pressed={done === value}
      onClick={() => { setDone(value); setEditing(undefined); setError(""); }}>
      {value ? "已完成" : "待处理"} <span>{items.filter(i => i.done === value).length}</span>
    </button>)}</nav>
    {error && <p role="alert">{error}</p>}
    {!visible.length && <p>{done ? "完成的待办会保留在这里。" : "暂无待办。可以直接记录，也可以从消息中加入。"}</p>}
    {visible.map(item => editing?.id === item.id
      ? <Editor key={item.id} item={editing} busy={busy} cancel={() => setEditing(undefined)}
          submit={(title, due) => commit({ ...editing, title, due })}/>
      : <article key={item.id}>
        <button className="pt-check" role="checkbox" aria-checked={done} aria-label={item.title} disabled={busy || !!editing}
          onClick={() => void commit({ ...item, done: !done })}>{done && <Check size={15}/>}</button>
        <div>
          <strong>{item.title}</strong>
          <footer>
            {item.due && <time className={!done && item.due < today ? "pt-late" : ""}>
              {!done && item.due < today && "已逾期 · "}{item.due === today ? "今天" : item.due} 截止
            </time>}
            {item.conversation && <button onClick={() => openChat(item.conversation!)}>{item.source || "来源会话"} <ArrowUpRight size={13}/></button>}
            <button disabled={busy || !!editing} onClick={() => setEditing(item)}><Pencil size={13}/>编辑</button>
            {!done && <button disabled={busy || !!editing} onClick={() => delegate(item)}><Bot size={15}/>交给 Agent</button>}
          </footer>
          {item.tasks.map(task => <button className="pt-task" key={task.id} onClick={() => openTask(task.id)}>
            {task.status} · {task.title} <ArrowUpRight size={14}/>
          </button>)}
          {!!item.tasks.length && !done && <small>任务进度单独更新，办妥后请手动勾选。</small>}
        </div>
      </article>)}
  </section>;
}
