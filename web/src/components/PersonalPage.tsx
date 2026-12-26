import { tr } from "@life-agent/language/locale";
import { useCallback, useEffect, useRef, useState } from "react";
import { newOpKey, postJSON, req } from "../api";
import { Checklist, type Entry, type Change } from "../packages/todo";
import { receiptHref, STATUS } from "../lib/task";
import { handoffLabel, type Handoff } from "../packages/priority";
import type { TaskStatus } from "../types";

const path = "/api/personal-todos";
const date = (at: Date) => new Date(at.getTime() - at.getTimezoneOffset() * 60000).toISOString().slice(0, 10);

export async function writePersonal({ id, title, due, done, revision, source, conversation }: Change) {
  return postJSON<{ notice: string } | undefined>(path, { id, title, due, done, revision, source, conversation }, { "X-Lifeagent-Admin": "1" });
}

export async function collect(id: string, text: string, conversation: string, source: string, due = 0, day?: string) {
  const result = await writePersonal({ id, title: text.trim().slice(0, 500) || "跟进消息", source: source.slice(0, 300),
    conversation, due: day || (due > 0 ? date(new Date(due)) : ""), done: false, revision: 0 });
  return result?.notice ?? tr("已加入待办");
}

type Incoming = Omit<Entry, "tasks"> & { tasks: (Entry["tasks"][number] & { request?: number; reply?: number; revision?: number })[] };

function usePersonal() {
  const [items, setItems] = useState<Entry[]>();
  const [error, setError] = useState("");
  const seq = useRef(0);
  const load = useCallback(async () => {
    const ticket = ++seq.current;
    try {
      const rows = await req<Incoming[]>(path);
      if (ticket !== seq.current) return;
      setItems(rows.map(row => ({ ...row, tasks: row.tasks.map(task => {
        if (!task.request) return { ...task, status: STATUS[task.status as TaskStatus]?.label ?? task.status };
        const h = { task: task.id, request: task.request, reply: task.reply, revision: task.revision ?? 0, state: task.status as Handoff["state"] };
        return { ...task, status: handoffLabel(h, row.capture?.revision ?? row.revision), href: receiptHref(h) };
      }) })));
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

export function PersonalPage({ showTitle, delegate, openTask, openChat, target }: {
  showTitle: boolean;
  target?: string | null;
  delegate: (item: Entry) => void; openTask: (id: string) => void; openChat: (id: string) => void;
}) {
  const { items, error, load } = usePersonal();
  return <div style={{ overflowY: "auto", flex: 1 }}>
    {error && <p role="alert" className="notice">{tr("待办刷新失败 ·")} {error} <button onClick={load}>{tr("重试")}</button></p>}
    {!items && !error && <p className="muted">{tr("正在读取待办…")}</p>}
    {items && <Checklist showTitle={showTitle} {...{ items, delegate, openTask, openChat, target }} today={date(new Date())} newID={newOpKey}
      setState={async ({ id, revision }, state) => {
        try { await postJSON("/api/priorities", { id, revision, state }, { "X-Lifeagent-Admin": "1" }); }
        finally { await load(); }
      }}
      save={async change => { try { await writePersonal(change); } finally { await load(); } }} />}
  </div>;
}
