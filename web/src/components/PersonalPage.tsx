import { useCallback, useEffect, useRef, useState } from "react";
import { newOpKey, isMock, postJSON, req } from "../api";
import { Checklist, type Entry, type Change } from "../packages/todo";
import { STATUS } from "../lib/task";
import type { TaskStatus } from "../types";

const path = "/api/personal-todos";
const date = (at: Date) => new Date(at.getTime() - at.getTimezoneOffset() * 60000).toISOString().slice(0, 10);

async function write({ id, title, due, done, revision, source, conversation }: Change) {
  return postJSON<{ notice: string } | undefined>(path, { id, title, due, done, revision, source, conversation }, { "X-Lifeagent-Admin": "1" });
}

export async function collect(id: string, text: string, conversation: string, source: string, due = 0) {
  const result = await write({ id, title: text.trim().slice(0, 500) || "跟进消息", source: source.slice(0, 300),
    conversation, due: due > 0 ? date(new Date(due)) : "", done: false, revision: 0 });
  return result?.notice ?? "已加入待办";
}

function usePersonal() {
  const [items, setItems] = useState<Entry[]>();
  const [error, setError] = useState("");
  const seq = useRef(0);
  const load = useCallback(async () => {
    const ticket = ++seq.current;
    try {
      const rows = await req<Entry[]>(path);
      if (ticket !== seq.current) return;
      setItems(rows.map(row => ({ ...row, tasks: row.tasks.map(task => ({
        ...task, status: STATUS[task.status as TaskStatus]?.label ?? task.status,
      })) })));
      setError("");
    } catch (e) { if (ticket === seq.current) setError((e as Error).message); }
  }, []);
  useEffect(() => {
    void load();
    const timer = setInterval(() => { if (!document.hidden) void load(); }, 15000);
    window.addEventListener("focus", load);
    return () => { clearInterval(timer); window.removeEventListener("focus", load); };
  }, [load]);
  return { items, error, load };
}

export function DueToday({ open }: { open: () => void }) {
  const { items } = usePersonal();
  const today = date(new Date());
  const due = items?.filter(item => !item.done && item.due && item.due <= today);
  if (!due?.length) return null;
  const late = due.filter(item => item.due < today).length;
  return <button className="priority-link" onClick={open}>
    <b>待办 · {late ? `${late} 件逾期` : `${due.length} 件今天截止`}</b>
    <span>{due[0].title}</span><span>›</span>
  </button>;
}

export function PersonalPage({ showTitle, delegate, openTask, openChat }: {
  showTitle: boolean;
  delegate: (item: Entry) => void; openTask: (id: string) => void; openChat: (id: string) => void;
}) {
  const { items, error, load } = usePersonal();
  return <div style={{ overflowY: "auto", flex: 1 }}>
    {isMock() && <p className="notice">示例数据 · 待办仅保留到本页刷新</p>}
    {error && <p role="alert" className="notice">待办刷新失败 · {error} <button onClick={load}>重试</button></p>}
    {!items && !error && <p className="muted">正在读取待办…</p>}
    {items && <Checklist showTitle={showTitle} {...{ items, delegate, openTask, openChat }} today={date(new Date())} newID={newOpKey}
      save={async change => { try { await write(change); } finally { await load(); } }} />}
  </div>;
}
